/**
 * `f.call(thisArg, ...)` and `f.bind(thisArg, ...)`, rewritten in place into code the compiler already knows:
 *
 *     o.m.call(t, a)   ->  t.m(a)
 *     f.call(null, a)  ->  f(a)
 *     o.m.bind(t, a)   ->  ((self, p) => (r) => self.m(p, r))(t, a)
 *     f.bind(null, a)  ->  ((fn, p) => (r) => fn(p, r))(f, a)
 *     C.s.bind(null)   ->  (() => (r) => C.s(r))()
 *
 * What cannot be rewritten with the meaning JavaScript gives it is an error.
 */
import type { CompilationOptions } from '../../../types.js';
import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import { ExpressionType } from '../../../../parser/expressions/expression-type.js';
import { BinaryExpression, ConstantExpression } from '../../../../parser/expressions/index.js';
import { augmentResults } from '../../../../pipeline/runner.js';
import type { ASTNode, LocatedASTNode } from '../../../../shared/extensions.js';
import { parseTemplate } from '../../../llvm/generator-lowering.js';
import type { TypeInferenceAnalyzer, TypeInferenceContext } from '../type-inference.js';
import { definingClass, resolveClassType } from './_inheritance.js';
import { anyType, undefinedType, type FunctionType, type Type } from './_types.js';
import { memberTypeOf } from './member.js';
import { resolveImportedFunction } from './class.js';
import { isJavaScriptModule } from './_javascript.js';

type Node = Record<string, any>;

/** `a`, `this`, `a.b.c`: reading it has no effect, so it may be read twice or not at all */
function pathOf(node: Node | undefined): string | undefined
{
    if (node?.['type'] === ExpressionType.ParameterExpression)
        return typeof node['name'] === 'string' ? node['name'] : undefined;
    if (node?.['type'] !== ExpressionType.MemberExpression || typeof node['member']?.value !== 'string')
        return undefined;
    const source = pathOf(node['source']);
    return source === undefined ? undefined : `${source}.${node['member'].value}`;
}

/** returns a message when the call cannot be given its JavaScript meaning, `undefined` otherwise */
export function rewriteCallAndBind(expression: any, context: TypeInferenceContext<any>, walker: TypeInferenceAnalyzer<any>): string | undefined
{
    const operation = expression.method?.value ?? expression.method?.name;
    const target = expression.source as Node | undefined;
    if (!target || operation !== 'call' && operation !== 'bind' && operation !== 'apply')
        return;
    // `.js` has the values: what is not written out below is up to the runtime, which takes the function as any
    const atRunTime = (): undefined =>
    {
        expression.source = Object.assign(new BinaryExpression(target as ExpressionLite, 'as', anyType as unknown as ExpressionLite), { loc: target['loc'] ?? expression.loc });
    };
    const isMember = target['type'] === ExpressionType.MemberExpression && typeof target['member']?.value === 'string';
    // `Object.hasOwnProperty.call(o, key)` is `Object.hasOwn(o, key)`
    if (operation === 'call' && isMember && target['member'].value === 'hasOwnProperty' && target['source']?.name === 'Object' && expression.arguments.length === 2)
    {
        expression.source = target['source'];
        expression.method = Object.assign(new ConstantExpression('hasOwn'), { loc: expression.loc });
        return;
    }
    if (pathOf(target) === undefined && target['type'] !== 'function-declaration')
        return;
    const typeOf = (node: unknown): Type<any> | undefined =>
    {
        augmentResults(context, walker.inferType(node as ASTNode as LocatedASTNode, context, walker));
        return context.getType(node as ExpressionLite) as Type<any> | undefined;
    };

    // a method of a class instance (a static method, or a field holding a function, is a plain function)
    const owner = isMember ? target['source'] as Node : undefined;
    const name: string | undefined = isMember ? target['member'].value : undefined;
    const ownerPath = pathOf(owner);
    const ownerClass = ownerPath !== undefined ? resolveClassType(context, typeOf(owner)) : undefined;
    const isStatic = ownerClass && ownerPath === ownerClass.name;
    const declaring = ownerClass && !isStatic ? definingClass(context, ownerClass, name!) : undefined;

    const [thisArg, ...rest] = expression.arguments as Node[];
    // in `.js`, `this` is handed over at run time, unless the function is known not to read it or gets the object it is called on
    if (isJavaScriptModule(context) && !ownerClass)
    {
        const named = typeOf(target);
        const callee = named?.kind === 'typeRef' ? resolveImportedFunction(context, named) ?? named : named;
        const noThis = !thisArg || thisArg['type'] === ExpressionType.ConstantExpression || typeOf(thisArg) === undefinedType;
        // (reading a name has no effect: it can be left out)
        const unread = (callee as { ignoresThis?: string } | undefined)?.ignoresThis === target['name'] && thisArg?.['type'] === ExpressionType.ParameterExpression;
        const direct = operation === 'call' && (isMember ? pathOf(thisArg) === ownerPath : unread || noThis && !(callee as { usesThis?: boolean }).usesThis);
        if (callee?.kind === 'function' && !direct)
            return atRunTime();
    }
    if (operation === 'apply')
        return;
    let signature: Type<any> | undefined;
    let selfType: Type<any> | undefined;
    // runs on an object: `__self.m(..)` rather than the function alone
    let onObject = !!declaring;
    if (declaring)
    {
        if (!thisArg)
            return `'${name}.${operation}' needs the object to run on`;
        signature = memberTypeOf(typeOf(owner)!, name!, context, expression.loc, false);
        selfType = typeOf(thisArg);
        if (pathOf(thisArg) !== ownerPath)
        {
            const selfClass = resolveClassType(context, selfType);
            if (definingClass(context, selfClass, name!)?.name !== declaring.name || declaring.virtualSlots?.includes(name!))
                return `'${ownerPath}.${name}.${operation}' on another object is only supported when both run the same method`;
        }
    }
    else
    {
        let type = ownerClass ? memberTypeOf(typeOf(owner)!, name!, context, expression.loc, !!isStatic) : typeOf(target);
        if (type?.kind === 'typeRef')
            type = resolveImportedFunction(context, type) ?? type;
        // not a function: an object with its own `call` / `bind` method
        if (type?.kind !== 'function')
            return;
        signature = type;
        // `o.m.bind(o)` on an interface or object type: `o` stays the receiver
        if (ownerPath !== undefined && !isStatic && pathOf(thisArg) === ownerPath)
        {
            onObject = true;
            selfType = typeOf(thisArg);
        }
        // nothing receives `this` here, so it is dropped: that must not drop an effect
        if (thisArg && thisArg['type'] !== ExpressionType.ConstantExpression && pathOf(thisArg) === undefined)
            return `the 'this' given to '${operation}' of a plain function must be a name or a constant`;
    }

    const callTarget = (): void =>
    {
        expression.source = isMember ? owner : undefined;
        expression.method = isMember ? Object.assign(new ConstantExpression(name!), { loc: target['member'].loc ?? expression.loc }) : target;
    };

    if (operation === 'call')
    {
        callTarget();
        if (onObject)
            expression.source = thisArg;
        expression.arguments = rest;
        return;
    }

    if (signature?.kind !== 'function')
        return `cannot tell the parameters of '${name ?? pathOf(target)}' to bind it`;
    const fn = signature as FunctionType<any>;
    if (fn.typeParams?.length || fn.parameters.some(parameter => (parameter as { rest?: boolean }).rest))
        return `'bind' of a generic or variadic function is not supported`;
    if (rest.length > fn.parameters.length)
        return `'bind' is given more arguments than the function takes`;

    // a static method is called through its class, it is not a value to hand over
    const staticMethod = !!isStatic && !onObject;
    const receiver = staticMethod ? [] : [onObject ? thisArg! : target];
    const bound = rest.map((_, index) => `__bound${index}`);
    const left = fn.parameters.slice(rest.length).map((_, index) => `__rest${index}`);
    const outerNames = [...(staticMethod ? [] : ['__self']), ...bound];
    const callee = staticMethod ? `${ownerPath}.${name}` : onObject ? `__self.${name}` : '__self';
    const options = (context.executedPhases['resolveImport'] as unknown as { options: CompilationOptions<any> }).options;
    const parsed: unknown[] = parseTemplate(options, `const __b = ((${outerNames.join(', ')}) => (${left.join(', ')}) => ${callee}(${[...bound, ...left].join(', ')}));`);
    const holder = parsed[0];
    const outer = (holder as Node)['declarations']?.[0]?.initializer ?? (holder as Node)['initializer'] ?? (holder as Node)['value'];

    // the lambdas are typed from the function they wrap
    const outerTypes = [...(staticMethod ? [] : [onObject ? selfType : fn]), ...rest.map((_, index) => fn.parameters[index]!.type)];
    outerTypes.forEach((type, index) => outer.parameters[index].declaredType = type);
    const inner = findLambda(outer.body);
    left.forEach((_, index) => inner!['parameters'][index].declaredType = fn.parameters[rest.length + index]!.type);

    expression.arguments = [...receiver, ...rest];
    expression.source = undefined;
    expression.method = outer;
}

function findLambda(node: unknown): Node | undefined
{
    if (!node || typeof node !== 'object')
        return undefined;
    if ((node as Node)['type'] === 'function-declaration')
        return node as Node;
    for (const [key, child] of Object.entries(node))
        if (key !== 'loc' && key !== 'parent')
        {
            const found = findLambda(child);
            if (found)
                return found;
        }
}
