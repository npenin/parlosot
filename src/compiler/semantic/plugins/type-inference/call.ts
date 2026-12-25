import { NewExpression } from '../../../../parser/expressions/new-expression.js';
import { copyPatternSource } from './instantiate.js';
import { hiddenConstructorArgumentsOf, templateOf } from '../../../runtime-classes.js';
import { builtInType, type ParamDescriptor } from './_types.js';
import { markElementArgument } from './_structural.js';
import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import { ExpressionType } from '../../../../parser/expressions/expression-type.js';
import type { TypeInferenceContext } from '../type-inference.js';
import type { TypeInferenceAnalyzer } from '../type-inference.js';
import { extendWalker, type PipelineRunResult } from '../../../../pipeline/types.js';
import type { ASTNode, Located, LocatedASTNode } from '../../../../shared/extensions.js';
import { augmentResults } from '../../../../pipeline/runner.js';
import type { ClassType, FunctionType, Type, TypeReference } from './_types.js';
import { restIsElement } from './_rest-parameter.js';
import type { CompilationOptions } from '../../../types.js';
import { parseTemplate } from '../../../llvm/generator-lowering.js';
import { memberTypeOf, namespaceMember } from './member.js';
import { UnaryExpression, ParameterExpression, ConstantExpression, BinaryExpression, TernaryExpression, MemberExpression, CallExpression } from '../../../../parser/expressions/index.js';
import { TernaryOperator } from '../../../../parser/expressions/ternary-operator.js';
import { formatType, typesEqual, returnTypeOf, specializeFunction, substituteTypeParams, unionOf } from './_type-match.js';
import { coerceBooleanResult, expectNumberResult, convertToIterable, insertImplicitCast, resolveTypeReference, arrayLayoutOf } from './_implicit-casts.js';
import { ECMAScriptStringMarker, ecmascriptStringType } from '../../../plugins/ecmascript-base/string.operators.js';
import { NumberRuntimeMarker, numberRuntimeType } from '../../../plugins/ecmascript-base/number-runtime.js';
import { factsOf, predicateFact, widen, wrapNarrow } from './_narrowing.js';
import { narrowKeyOf } from '../../../plugins/serialize/index.js';
import { exportOfModule } from './_declare.js';
import { isJavaScriptModule } from './_javascript.js';
import { inferFunctionTemplateCall, inferMethodTemplateCall } from './_generic-calls.js';
import { bindAliasParam, findClassDeclaration, resolveClassType, lookupTypeAliasParams, lookupRegisteredAlias } from './_inheritance.js';
import { declareFromAnyModule } from './_declare.js';
import { resolveDeclared } from './interface.js';
import { resolveImportedFunction } from './class.js';
import { rewriteCallAndBind } from './_function-methods.js';
import { isClassValue, arrayElementOf, numberType, anyType, ArrayClassType, booleanType, stringType, unknownType, voidType, i32 as nativeI32 } from './_types.js';
import type { ClassDeclaration } from '../../../../parser/statements/index.js';


const smallNumberKinds = new Set(['i8', 'i16', 'i32', 'u8', 'u16', 'u32', 'float', 'double']);

/** `f(...pair)` where `pair` is a variable of a tuple type: the length is known, so it is `f(pair[0], pair[1])` */
function expandTupleSpreads(expression: Located & CallExpression<any, any>, context: TypeInferenceContext<any>): void
{
    const args = expression.arguments as unknown as { type?: string; source?: { type?: string; name?: string; loc?: Located['loc'] } }[];
    for (let index = args.length - 1; index >= 0; index--)
    {
        const spread = args[index]!;
        const name = spread.type === 'spread' && spread.source?.type === ExpressionType.ParameterExpression ? spread.source.name : undefined;
        const type = name ? widen(context.lookupVariable(name)?.type) : undefined;
        if (type?.kind !== 'tuple' || type.elements.some(element => element.rest))
            continue;
        const loc = spread.source!.loc ?? expression.loc;
        args.splice(index, 1, ...type.elements.map((_, position) => Object.assign(new MemberExpression(
            Object.assign(new ParameterExpression(name!), { loc }) as never,
            Object.assign(new ConstantExpression(position), { loc }) as never, false), { loc }) as never));
    }
}

/**
 * Replaces an enum given as the argument of `call` with the object TypeScript makes of it: a property per member, and for a
 * numeric member the name under its value too.
 */
function objectForEnum(call: Located & CallExpression<any, any>, context: TypeInferenceContext<any>): void
{
    const argument = call.arguments[0] as unknown as { type?: string; name?: string; loc?: Located['loc'] };
    let type = argument.type === ExpressionType.ParameterExpression && argument.name ? context.lookupVariable(argument.name)?.type : undefined;
    // (an imported enum is bound to a reference to it)
    if (type?.kind === 'typeRef')
        type = resolveDeclared(context, type);
    if (type?.kind !== 'enum')
        return;
    const names: string[] = [];
    const values: string[] = [];
    for (const [name, value] of type.members)
    {
        if (typeof value === 'number')
            names.push(`${JSON.stringify(String(value))}: ${JSON.stringify(name)}`);
        values.push(`${JSON.stringify(name)}: ${JSON.stringify(value)}`);
    }
    const options = (context.executedPhases.resolveImport as unknown as { options: CompilationOptions<any> }).options;
    const [statement] = parseTemplate(options, `({ ${[...names, ...values].join(', ')} });`);
    call.arguments[0] = statement!['expression'] as never;
}

/** the comparator of `sort()` without argument */
function textComparator(loc: Located['loc']): unknown
{
    const at = <T extends object>(node: T): T => Object.assign(node, { loc });
    const text = (name: string) => at({ type: ExpressionType.CallExpression, arguments: [at(new ParameterExpression(name))], optional: false, method: at(new ParameterExpression('String')) });
    const receiver = at({ type: ExpressionType.ConstantExpression, value: ECMAScriptStringMarker });
    // typed like the calls operators synthesize (see `synthesizedType` above)
    const compare = at({
        type: ExpressionType.CallExpression, arguments: [text('$x'), text('$y')], optional: false, synthesizedType: numberType,
        source: receiver,
        method: at({ type: ExpressionType.ConstantExpression, value: 'compare' }),
    });
    return at({
        type: 'function-declaration',
        name: `anonymous<${crypto.randomUUID()}>`,
        isAsync: false,
        parameters: ['$x', '$y'].map(name => ({ name, optional: false, rest: false, declaredType: undefined, loc })),
        returnType: undefined,
        body: at({ statementKind: 'block', statements: [at({ statementKind: 'return', value: compare })] }),
        exported: false,
    });
}

/** `sizeof<T>()` and `offsetof<T>("field")`: compile-time constants over the layout of a native class */
export function isLayoutIntrinsic(expression: CallExpression<any, any>): 'sizeof' | 'offsetof' | undefined
{
    const name = (expression.method as { name?: unknown }).name;
    if (expression.typeArgs?.length !== 1)
        return undefined;
    if (name === 'sizeof' && expression.arguments.length === 0)
        return 'sizeof';
    if (name === 'offsetof' && expression.arguments.length === 1)
        return 'offsetof';
    return undefined;
}

export class TypeInferenceCallExpressionWalkerPlugin
    extends extendWalker<'inferType', TypeInferenceContext<any>, LocatedASTNode, Located & CallExpression<any, any>, LocatedASTNode, LocatedASTNode, Located & ExpressionLite, TypeInferenceAnalyzer<any>>('inferType',
        function (expression: LocatedASTNode,
            context: TypeInferenceContext<any>,
            walker: TypeInferenceAnalyzer<any>): expression is Located & CallExpression<any, any>
        {
            return 'type' in expression && expression.type === ExpressionType.CallExpression;
        },
        function (
            expression: Located & CallExpression<any, any>,
            context: TypeInferenceContext<Type<any>>,
            walker: TypeInferenceAnalyzer<any>
        ): PipelineRunResult<LocatedASTNode>
        {
            // `f!(x)` / `o.m!(x)`: the call of a non-null assertion is a call of what it asserts
            for (let method = expression.method as unknown as { type?: string; operator?: string; right?: { name?: unknown }; left?: { type?: string; source?: unknown; member?: unknown; name?: unknown } };
                method?.type === 'binary' && method.operator === 'as' && method.right?.name === '##Mandatory' && method.left;
                method = expression.method as unknown as typeof method)
            {
                const inner = method.left!;
                if (inner.type === ExpressionType.MemberExpression && inner.source && inner.member && !expression.source)
                {
                    expression.source = inner.source as never;
                    expression.method = inner.member as never;
                }
                else if (!expression.source && typeof inner.name === 'string')
                    expression.method = inner as never;
                else
                    break;
            }

            if (!expression.source && (expression.method as { name?: unknown }).name === 'super')
                return inferSuperCall(expression, context, walker);
            copyPatternSource(expression, context, walker);

            // `sizeof<T>()` / `offsetof<T>("field")`: the C layout of a native class, a constant (answered at emit time)
            if (!expression.source && isLayoutIntrinsic(expression))
            {
                context.setType(expression, nativeI32 as Type<any>);
                return context;
            }

            expandTupleSpreads(expression, context);

            const unsupported = rewriteCallAndBind(expression, context, walker);
            if (unsupported)
                return context.reportRecoverableError(unsupported, expression.loc);

            calleeFromElement(expression, context, walker);

            // `f(g)` / `Box.map(b, g)` on a generic function / static method specialized per call
            const specialized = inferFunctionTemplateCall(expression, context, walker);
            if (specialized)
                return specialized;
            // `ns.f(...)` on a namespace import: a call of the aliased import `ns.f`
            const namespaced = namespaceMember(expression.source as ExpressionLite | undefined, expression.method as ExpressionLite, context);
            if (namespaced)
            {
                expression.source = undefined as any;
                expression.method = Object.assign(new ParameterExpression(namespaced), { loc: expression.loc }) as any;
            }
            // `String(x)` -> `x.toString()` (typed as the `String` global call signature otherwise)
            if (!expression.source && expression.method.type === ExpressionType.ParameterExpression
                && (expression.method as { name?: unknown }).name === 'String' && expression.arguments.length === 1)
            {
                const argResult = walker.inferType(expression.arguments[0] as ASTNode as LocatedASTNode, context, walker);
                augmentResults(context, argResult);
                const arg = (argResult.output ?? expression.arguments[0]) as Located & ExpressionLite;
                const argType = argResult.success ? context.getType(arg) : undefined;
                let plain = argType ? widen(argType) : undefined;
                if (plain?.kind === 'literal') plain = plain.parent;
                // already a string: identity
                if (plain && ((plain.kind === 'primitive' && plain.name === 'string') || (plain.kind === 'class' && plain.name === 'String')))
                    return context.pass(arg as any) as any;
                expression.source = arg as any;
                expression.method = Object.assign(new ConstantExpression('toString'), { loc: expression.loc }) as any;
                // the text of the value, not a call of a `toString` it may bring (which the emit would look up)
                (expression as { textOfValue?: boolean }).textOfValue = true;
                (expression.arguments as unknown[]).length = 0;
                // the argument was inferred just above: walking it again could trip over what the first walk rewrote (`new B().n`)
                (expression as { sourceInferred?: boolean }).sourceInferred = argResult.success;
                // `String(a?.b)` calls it on the value, absent or not: the call is no part of the `?.` chain
                (expression as { chainGuarded?: boolean }).chainGuarded = true;
            }
            // `Symbol(description)` -> `Symbol.create(description)` (a symbol is not made with `new`)
            if (!expression.source && expression.method.type === ExpressionType.ParameterExpression && (expression.method as { name?: unknown }).name === 'Symbol'
                && expression.arguments.length <= 1)
            {
                const bound = context.lookupVariable('Symbol')?.type;
                if (!bound || bound.kind === 'class' && bound.name === 'Symbol' || bound.kind === 'typeRef' && bound.name === 'Symbol')
                {
                    const at = <T extends object>(node: T): T => Object.assign(node, { loc: expression.loc });
                    expression.source = at(new ParameterExpression('Symbol')) as any;
                    expression.method = at(new ConstantExpression('create')) as any;
                    if (!expression.arguments.length)
                        (expression.arguments as unknown[]).push(at(new ParameterExpression('undefined')));
                }
            }
            // `BigInt(value)` -> `BigIntValue.from(value)`
            if (!expression.source && expression.method.type === ExpressionType.ParameterExpression && (expression.method as { name?: unknown }).name === 'BigInt'
                && expression.arguments.length === 1)
            {
                const at = <T extends object>(node: T): T => Object.assign(node, { loc: expression.loc });
                expression.source = at(new ParameterExpression('BigIntValue')) as any;
                expression.method = at(new ConstantExpression('from')) as any;
            }
            // `Boolean(x)` -> `!!x`; `Number(x)`: identity on numbers, `tsn_toNumber(x)` on strings, `tsn_anyToNumber(x)` on the rest
            if (!expression.source && expression.method.type === ExpressionType.ParameterExpression
                && ((expression.method as { name?: unknown }).name === 'Boolean' || (expression.method as { name?: unknown }).name === 'Number')
                && expression.arguments.length === 1)
            {
                const isBoolean = (expression.method as { name?: unknown }).name === 'Boolean';
                const argResult = walker.inferType(expression.arguments[0] as ASTNode as LocatedASTNode, context, walker);
                augmentResults(context, argResult);
                const arg = (argResult.output ?? expression.arguments[0]) as Located & ExpressionLite;
                const at = <T extends object>(node: T): T => Object.assign(node, { loc: expression.loc });
                if (isBoolean)
                {
                    const negated = at(new UnaryExpression(at(new UnaryExpression(arg, '!' as any)) as ExpressionLite, '!' as any)) as ASTNode as LocatedASTNode;
                    const negatedResult = walker.inferType(negated, context, walker);
                    augmentResults(context, negatedResult);
                    // the walk may hand back a stale output (the operand `arg`): the replacement must stay a `!`
                    const replaced = negatedResult.output as { type?: unknown } | undefined;
                    return context.pass((replaced && replaced !== arg as unknown && replaced.type === ExpressionType.UnaryExpression ? replaced : negated) as any) as any;
                }
                let plain = argResult.success ? widen(context.getType(arg) ?? unknownType) : undefined;
                if (plain?.kind === 'literal') plain = plain.parent;
                if (plain?.kind === 'primitive' && plain.name === 'number')
                    return context.pass(arg as any) as any;
                if (plain && ((plain.kind === 'primitive' && plain.name === 'string') || (plain.kind === 'class' && plain.name === 'String')))
                {
                    expression.method = at(new ParameterExpression('tsn_toNumber')) as any;
                }
                else if (plain && (plain.kind === 'union' || plain.kind === 'primitive'
                    && (plain.name === 'boolean' || plain.name === 'null' || plain.name === 'undefined' || plain.name === 'any' || plain.name === 'unknown')))
                {
                    expression.method = at(new ParameterExpression('tsn_anyToNumber')) as any;
                }
            }
            // `Number.parseInt(s, radix)` / `Number.parseFloat(s)` are the globals
            const numberSource = expression.source as { type?: string; name?: unknown } | undefined;
            if (numberSource?.type === ExpressionType.ParameterExpression && numberSource.name === 'Number'
                && ((expression.method as { value?: unknown }).value === 'parseInt' || (expression.method as { value?: unknown }).value === 'parseFloat'))
            {
                expression.source = undefined as any;
                const written: any = expression.method;
                expression.method = Object.assign(new ParameterExpression(written.value), { loc: expression.loc }) as any;
            }
            // `Array.isArray(x)`: a boolean (answered from the static type, or from the tag of a boxed value, at emit time)
            if (arraySourceName(expression) && (expression.method as { value?: unknown }).value === 'isArray' && expression.arguments.length === 1)
            {
                augmentResults(context, walker.inferType(expression.arguments[0] as ASTNode as LocatedASTNode, context, walker));
                // `x` (a name or a member chain) narrows to its array members when true, to the others when false
                const subject = expression.arguments[0] as ExpressionLite;
                const key = narrowKeyOf(subject);
                const subjectType = widen(context.getType(subject));
                const members = subjectType?.kind === 'union' ? subjectType.members : subjectType ? [subjectType] : [];
                const arrays = members.filter(isArrayLike);
                const others = members.filter(member => !isArrayLike(member));
                const pick = (list: Type<any>[]): Type<any> => list.length === 1 ? list[0]! : { kind: 'union', members: list };
                // an `unknown` / `any` / record (no array among its members) is an array of anything when the test holds
                const opaque = subjectType && !arrays.length && (subjectType.kind === 'object' || subjectType.kind === 'primitive' && (subjectType.name === 'unknown' || subjectType.name === 'any'));
                if (key && opaque)
                {
                    context.setType(expression, wrapNarrow<any>(booleanType, [{ key, whenTrue: { kind: 'typeRef', name: 'Array', base: ArrayClassType, typeArgs: [anyType] } as Type<any>, whenFalse: subjectType }])!);
                    return context;
                }
                context.setType(expression, key && arrays.length && others.length
                    ? wrapNarrow<any>(booleanType, [{ key, whenTrue: pick(arrays), whenFalse: pick(others) }])!
                    : booleanType);
                return context;
            }
            const arraySource = expression.source as { type?: string; name?: unknown } | undefined;
            // `Object.values(E)` of an enum: an enum is its members, there is no object of it at run time, so one is made here
            if (arraySource?.type === ExpressionType.ParameterExpression && arraySource.name === 'Object' && expression.arguments.length === 1
                && ['keys', 'values', 'entries'].includes(String((expression.method as { value?: unknown }).value)))
                objectForEnum(expression, context);
            // `Array.from(x)` / `Array.from(x, fn)`: a copy of the array, the values of a Set, the entries of a Map (optionally mapped)
            if (arraySource?.type === ExpressionType.ParameterExpression && arraySource.name === 'Array'
                && (expression.method as { value?: unknown }).value === 'from' && expression.arguments.length >= 1 && expression.arguments.length <= 2)
            {
                const loc = expression.loc;
                const at = <T extends object>(node: T): T => Object.assign(node, { loc });
                const iterableResult = walker.inferType(expression.arguments[0] as ASTNode as LocatedASTNode, context, walker);
                augmentResults(context, iterableResult);
                const iterable = (iterableResult.output ?? expression.arguments[0]) as Located & ExpressionLite;
                const rawType = iterableResult.success ? widen(context.getType(iterable)) : undefined;
                const collectionName = templateOf(rawType?.kind === 'class' ? rawType.name
                    : rawType?.kind === 'typeRef' ? (rawType.base?.kind === 'class' ? rawType.base.name : rawType.name) : '')
                // a `Map`, a `Set` or one of their iterators hands out an array through `[Symbol.iterator]()`
                const copyMethod = collectionName === 'Map' || collectionName === 'Set' || collectionName === 'CollectionIterator' ? '__iterator' : 'slice';
                let copy = at(new CallExpression(iterable as never, at(new ConstantExpression(copyMethod)) as never, [], false));
                (copy as { sourceInferred?: boolean }).sourceInferred = true;
                if (expression.arguments.length === 2)
                    copy = at(new CallExpression(copy as never, at(new ConstantExpression('map')) as never, [expression.arguments[1]!] as never, false));
                const rewritten = walker.inferType(copy as unknown as LocatedASTNode, context, walker);
                augmentResults(context, rewritten);
                return context.pass((rewritten.output ?? copy) as any) as any;
            }
            let previous = expression.source as ExpressionLite as Located & ExpressionLite | undefined;
            // a call an operator synthesized earlier (the tree is walked again by another inference context): typed as the operator typed it, its arguments walked again
            const synthesized = expression as { synthesizedType?: Type<any>; synthesizedArguments?: boolean };
            // `NumberRuntime.toString(n)`, written by an earlier walk (`'a' + n`, `n.toString()`): only that walk typed its receiver
            if (previous && (previous as { value?: unknown }).value === NumberRuntimeMarker)
                context.setType(previous as ExpressionLite, numberRuntimeType as Type<any>);
            if (previous && synthesized.synthesizedType && (previous as { value?: unknown }).value === ECMAScriptStringMarker && !context.getType(expression))
            {
                const rewalked = expression.arguments.map(argument => walker.inferType(argument as ASTNode as LocatedASTNode, context, walker));
                rewalked.forEach(result => augmentResults(context, result));
                rewalked.forEach((result, index) => { if (result.output) expression.arguments[index] = result.output as never; });
                context.setType(previous as ExpressionLite, ecmascriptStringType as Type<any>);
                context.setType(expression, synthesized.synthesizedType);
                return context;
            }
            // an operator's synthesized call (`ECMAScriptString.concat(a, b)` for `a + b`) is typed by the operator; a second
            // walk over the same node (an array literal element is inferred twice) has nothing new to learn from its class receiver
            if (previous && ((previous as { value?: unknown }).value === ECMAScriptStringMarker || typeof (previous as { value?: unknown }).value === 'function') && context.getType(expression))
                return context;
            // `super.method(...)`: the receiver is `this`, typed as the base class; dispatch is static
            const isSuperReceiver = !!previous && (previous as { name?: unknown }).name === 'super' && (previous as { type?: string }).type === ExpressionType.ParameterExpression;
            if (isSuperReceiver)
            {
                const self = resolveClassType(context, context.lookupVariable('this')?.type);
                const base = resolveClassType(context, self?.superClass);
                if (!base)
                    return context.reportRecoverableError("'super' used outside of a derived class", expression.loc);
                context.setType(previous!, base as Type<any>);
                (expression as { superTarget?: string }).superTarget = base.name;
            }
            if (previous && !isSuperReceiver && (previous as ExpressionLite & { value?: unknown }).value !== NumberRuntimeMarker
                && (previous as ExpressionLite & { value?: unknown }).value !== ECMAScriptStringMarker && typeof (previous as ExpressionLite & { value?: unknown }).value !== 'function')
            {
                // a receiver the caller already inferred (`Array.from(x)` -> `x.slice()`) keeps its type: walking it again could replace it (`(a as T).m`)
                const sourceResult = (expression as { sourceInferred?: boolean }).sourceInferred && context.getType(expression.source as ExpressionLite)
                    ? context.pass(expression.source as never) as PipelineRunResult<never>
                    : walker.inferType(expression.source as ExpressionLite as LocatedASTNode, context, walker)
                augmentResults(context, sourceResult);
                if (sourceResult.success)
                {
                    previous = (sourceResult.output ?? previous) as Located & ExpressionLite | undefined;
                    // an operator with a `replace` (`(x as T)`) hands back a new node: it owns the type
                    if (previous && previous !== (expression.source as unknown))
                        expression.source = previous as any;
                }

                // `(n).toString()` on a number -> `NumberRuntime.toString(n)` (runtime written in the language itself)
                const receiverType = context.getType(previous as ExpressionLite);
                let plainType = receiverType ? widen(receiverType) : undefined;
                // `number | undefined` (e.g. `map.get(k).toString()`): the value's own type
                if (plainType?.kind === 'union')
                {
                    const present = plainType.members.filter(t => !(t.kind === 'primitive' && (t.name === 'undefined' || t.name === 'null')))
                        // `5 | 2` (the branches of a ternary) is called like any number
                        .map(t => t.kind === 'literal' && t.parent.kind === 'primitive' && t.parent.name === 'number' ? t.parent : t);
                    // the same member read through several union parts (`op.precedence` on an operator union) has one type
                    if (present.length >= 1 && present.every(candidate => typesEqual(candidate, present[0]!)))
                        plainType = present[0];
                }
                // `p.add(n)` on a `ptr`: the pointer moved by n bytes (its address is computed at emit time)
                if (plainType?.kind === 'native' && (plainType.native as { kind?: string }).kind === 'ptr' && expression.arguments.length === 1
                    && expression.method.type === ExpressionType.ConstantExpression && (expression.method as ConstantExpression<string>).value === 'add')
                {
                    const offsetResult = walker.inferType(expression.arguments[0] as ASTNode as LocatedASTNode, context, walker);
                    augmentResults(context, offsetResult);
                    if (!offsetResult.success)
                        return offsetResult as never;
                    (expression.arguments as unknown[])[0] = offsetResult.output ?? expression.arguments[0];
                    (expression as { pointerAdd?: boolean }).pointerAdd = true;
                    context.setType(expression, plainType as Type<any>);
                    return context;
                }
                // `a.sort()` sorts by the text of the elements: `a.sort((x, y) => ECMAScriptString.compare(String(x), String(y)))`
                if (expression.arguments.length === 0 && plainType && isArrayLike(plainType)
                    && expression.method.type === ExpressionType.ConstantExpression && (expression.method as ConstantExpression<string>).value === 'sort')
                    (expression.arguments as unknown[]).push(textComparator(expression.loc));
                // `s.replace(re, x)` / `replaceAll` / `split` / `search` / `match` / `matchAll` with a regex: the RegExp runtime does the work, `re.replace(s, x)`
                const regexMethod = expression.method.type === ExpressionType.ConstantExpression ? (expression.method as ConstantExpression<string>).value : undefined;
                const isStringReceiver = plainType !== undefined
                    && (plainType.kind === 'primitive' && plainType.name === 'string' || plainType.kind === 'class' && plainType.name === 'String'
                        || plainType.kind === 'literal' && plainType.parent.kind === 'primitive' && plainType.parent.name === 'string');
                if (isStringReceiver && typeof regexMethod === 'string' && ['replace', 'replaceAll', 'split', 'search', 'match', 'matchAll'].includes(regexMethod) && expression.arguments.length >= 1)
                {
                    const patternResult = walker.inferType(expression.arguments[0] as ASTNode as LocatedASTNode, context, walker);
                    augmentResults(context, patternResult);
                    const pattern = (patternResult.output ?? expression.arguments[0]) as Located & ExpressionLite;
                    const patternType = patternResult.success ? widen(context.getType(pattern)) : undefined;
                    const isRegex = patternType !== undefined
                        && (patternType.kind === 'primitive' && patternType.name === 'regex' || patternType.kind === 'class' && patternType.name === 'RegExp'
                            || patternType.kind === 'typeRef' && (patternType.name === 'RegExp' || patternType.base?.kind === 'class' && patternType.base.name === 'RegExp'));
                    if (isRegex)
                    {
                        const loc = expression.loc;
                        const rewritten = Object.assign(new CallExpression(pattern as never, Object.assign(new ConstantExpression(regexMethod === 'replaceAll' ? 'replace' : regexMethod), { loc }) as never,
                            [previous, ...(expression.arguments as unknown[]).slice(1)] as never, false), { loc });
                        // `x?.replace(re, y)` with `x` absent: the receiver is an argument now, so the test of `?.` is written out
                        const receiverMayBeAbsent = receiverType?.kind === 'union' && receiverType.members.some(member => member.kind === 'primitive' && (member.name === 'undefined' || member.name === 'null'));
                        const absentPossible = expression.optional && receiverMayBeAbsent
                            && (previous?.type === ExpressionType.ParameterExpression || previous?.type === ExpressionType.MemberExpression);
                        const at = <T extends object>(node: T): T => Object.assign(node, { loc });
                        const guarded = absentPossible
                            ? at(new TernaryExpression(
                                at(new BinaryExpression(previous as never, '!=', at(new ParameterExpression('undefined')) as never)) as never,
                                TernaryOperator.Question, rewritten as never, at(new ParameterExpression('undefined')) as never))
                            : rewritten;
                        const rewrittenResult = walker.inferType(guarded as unknown as LocatedASTNode, context, walker);
                        augmentResults(context, rewrittenResult);
                        return context.pass((rewrittenResult.output ?? guarded) as any) as any;
                    }
                }
                const namesToString = expression.method.type === ExpressionType.ConstantExpression
                    && (expression.method as ConstantExpression<string>).value === 'toString';
                const isToString = namesToString && expression.arguments.length === 0;
                // (a `number | undefined` or `boolean | undefined` is turned into text by the value, which knows when it is absent)
                const mayBeAbsent = receiverType?.kind === 'union' && receiverType.members.some(member => member.kind === 'primitive' && (member.name === 'undefined' || member.name === 'null'));
                // `(a === b).toString()` -> `(a === b) ? 'true' : 'false'`
                if (isToString && !mayBeAbsent && plainType !== undefined
                    && (plainType.kind === 'primitive' && plainType.name === 'boolean'
                        || plainType.kind === 'literal' && plainType.parent.kind === 'primitive' && plainType.parent.name === 'boolean'
                        // what comparing two fixed-width numbers gives
                        || plainType.kind === 'native' && (plainType.native as { kind: string }).kind === 'i1'))
                {
                    const at = <T extends object>(node: T): T => Object.assign(node, { loc: expression.loc });
                    const chosen = at(new TernaryExpression(previous as never, TernaryOperator.Question,
                        at(new ConstantExpression('true')) as never, at(new ConstantExpression('false')) as never));
                    const chosenResult = walker.inferType(chosen as unknown as LocatedASTNode, context, walker);
                    augmentResults(context, chosenResult);
                    return context.pass((chosenResult.output ?? chosen) as any) as any;
                }
                const isNumber = plainType !== undefined
                    && ((plainType.kind === 'primitive' && plainType.name === 'number')
                        // `u32`, `i32`, `u8`, ... (64-bit integers do not all fit in a number)
                        || (plainType.kind === 'native' && smallNumberKinds.has((plainType.native as { kind: string }).kind))
                        || (plainType.kind === 'literal' && plainType.parent.kind === 'primitive' && plainType.parent.name === 'number'));
                // (a number is also written in a given radix)
                if (isNumber && !mayBeAbsent && namesToString && expression.arguments.length <= 1)
                {
                    const marker = { type: ExpressionType.ConstantExpression, value: NumberRuntimeMarker, loc: expression.loc } as unknown as Located & ExpressionLite;
                    context.setType(marker, numberRuntimeType as Type<any>);
                    (expression as { arguments: unknown[] }).arguments = [previous, ...expression.arguments];
                    // `n.toString(16)`
                    if (!isToString)
                        expression.method = Object.assign(new ConstantExpression('toStringRadix'), { loc: expression.loc }) as never;
                    expression.source = marker as any;
                    previous = marker;
                }
            }
            // `box.with(g)` on a generic method specialized per call
            if (previous)
            {
                const method = inferMethodTemplateCall(expression, context, walker, previous);
                if (method)
                    return method;
            }
            // an array as text is its elements joined with commas. A tuple (`[3, 4]` written in place, or inside an unannotated
            // array) is stored another way, which `join` cannot read: say so rather than print what is not there
            const joined = (expression.method as { value?: unknown }).value;
            if (previous && expression.method.type === ExpressionType.ConstantExpression && (joined === 'join' || joined === 'toString'))
            {
                let receiver = oneOf(widen(context.getType(previous as ExpressionLite) ?? unknownType) as Type<any>);
                let element = isArrayLike(receiver) ? arrayElementOf(receiver) : undefined;
                // `const a = [[1,2],[3,4]]`: the type of every entry listed once each, which is one type
                if (element && oneOf(element) !== element)
                {
                    element = oneOf(element);
                    receiver = { kind: 'typeRef', name: 'Array', typeArgs: [element] } as Type<any>;
                }
                if (isArrayLike(receiver))
                {
                    context.setType(previous as ExpressionLite, receiver);
                    // a literal written in place is read here, not by the `any` parameter around it: it holds plain elements
                    delete (previous as { boxedElements?: boolean }).boxedElements;
                }
                if (receiver.kind === 'tuple' || element?.kind === 'tuple')
                    return context.reportRecoverableError('cannot turn a tuple into text: give the array a type, as in `const a: number[][] = ..`', expression.loc);
                if (joined === 'toString' && expression.arguments.length === 0 && isArrayLike(receiver))
                    (expression as { method: unknown }).method = Object.assign(new ConstantExpression('join'), { loc: expression.loc });
            }
            // `xs.indexOf(x)` / `xs.includes(x)` -> `xs.findIndex(v => v === x)` / `xs.some(v => v === x)`
            // `xs.join(sep)` -> `xs.reduce((a, v, i) => (i === 0 ? "" : a + sep) + v, "")`
            if (previous && expression.method.type === ExpressionType.ConstantExpression && expression.arguments.length <= 1
                && (expression.method as ConstantExpression<string>).value === 'join')
            {
                let arrayish = widen(context.getType(previous as ExpressionLite) ?? unknownType) as Type<any>;
                // `xs?.join(sep)`: the array of `T[] | undefined`
                if (arrayish.kind === 'union')
                {
                    const present = arrayish.members.filter(member => !(member.kind === 'primitive' && (member.name === 'undefined' || member.name === 'null')));
                    if (present.length === 1)
                        arrayish = present[0] as Type<any>;
                }
                const isArray = isArrayLike(arrayish);
                if (isArray)
                {
                    const loc = expression.loc;
                    const at = <T extends object>(node: T): T => Object.assign(node, { loc });
                    const separator = expression.arguments[0] ?? at(new ConstantExpression(','));
                    const parameter = (name: string) => ({ name, type: 'parameter-declaration', declaredType: undefined, mutable: true, optional: false, exported: false, rest: false, initializer: undefined, loc });
                    // (as in a template, not as in a sum: an element is turned into text)
                    const concat = (left: unknown, right: unknown) => Object.assign(at(new BinaryExpression(left as ExpressionLite, '+', right as ExpressionLite)), { isTemplate: true });
                    // an array element is joined itself (`[[1, 2], [3]]` reads "1,2,3")
                    const element = arrayElementOf(arrayish);
                    const text = () => element && isArrayLike(element)
                        ? at(new CallExpression(at(new ParameterExpression('$v')) as never, at(new ConstantExpression('join')) as never, [] as never, false))
                        : at(new ParameterExpression('$v'));
                    // `(i === 0 ? "" : a + sep) + v` (a bare `v` branch would return the element unconverted)
                    const pick = concat(at(new TernaryExpression(
                        at(new BinaryExpression(at(new ParameterExpression('$i')) as ExpressionLite, '===', at(new ConstantExpression(0)) as ExpressionLite)) as ExpressionLite,
                        TernaryOperator.Question,
                        at(new ConstantExpression('')) as ExpressionLite,
                        concat(at(new ParameterExpression('$a')), separator),
                    )), text());
                    const lambda = {
                        type: 'function-declaration', name: 'anonymous<' + crypto.randomUUID() + '>', isAsync: false, returnType: undefined,
                        parameters: [parameter('$a'), parameter('$v'), parameter('$i')],
                        body: { statementKind: 'block', loc, statements: [{ statementKind: 'return', loc, value: pick }] },
                        exported: false, generic: undefined, loc,
                    };
                    (expression as { method: unknown }).method = Object.assign(Object.create(Object.getPrototypeOf(expression.method)), expression.method, { value: 'reduce' });
                    (expression as { arguments: unknown[] }).arguments = [lambda, at(new ConstantExpression(''))];
                }
            }
            if (previous && expression.method.type === ExpressionType.ConstantExpression && expression.arguments.length === 1)
            {
                const name = (expression.method as ConstantExpression<string>).value;
                let arrayish = widen(context.getType(previous as ExpressionLite) ?? unknownType) as Type<any>;
                // `xs?.includes(v)` on `T[] | undefined`: the method of the array (the absence is tested before the call)
                let mayBeAbsent = false;
                if (arrayish.kind === 'union')
                {
                    const presentMembers = arrayish.members.filter(member => !(member.kind === 'primitive' && (member.name === 'undefined' || member.name === 'null')));
                    if (presentMembers.length === 1)
                    {
                        // `a?.b.find(f)`: the `?.` earlier in the chain means there may be no array at all
                        mayBeAbsent = presentMembers.length < arrayish.members.length;
                        arrayish = widen(presentMembers[0]!) as Type<any>;
                    }
                }
                const isArray = isArrayLike(arrayish);
                // `xs.find(f)` -> `((a) => { const i = a.findIndex(f); return i < 0 ? undefined : a[i]; })(xs)`: the receiver and `f` run once, and the
                // miss is typed `undefined` at the call site, which knows how its element type spells it (a slot cannot: a `0` and a miss look alike)
                if (isArray && name === 'find')
                {
                    const loc = expression.loc;
                    const at = <T extends object>(node: T): T => Object.assign(node, { loc });
                    const identifier = (id: string) => at(new ParameterExpression(id)) as ExpressionLite;
                    // `xs?.find(f)`: no array, no index (`$a?.findIndex(f) ?? -1`), so the miss branch is taken
                    // (a `?.` anywhere in the receiver (`a?.b.items.find(f)`) short-circuits this call too)
                    let chained = false;
                    let link = previous as unknown as { optional?: boolean; source?: unknown } | undefined;
                    for (let depth = 0; link && depth < 12; depth++)
                    {
                        if (link.optional)
                            chained = true;
                        link = link.source as typeof link;
                    }
                    const isOptional = mayBeAbsent || chained || !!(expression as { optional?: boolean }).optional;
                    const search = at(new CallExpression(identifier('$a') as any, at(new ConstantExpression('findIndex')) as any, [expression.arguments[0]! as never], isOptional));
                    const index = isOptional
                        ? at(new TernaryExpression(search as ExpressionLite, TernaryOperator.Question, search as ExpressionLite, at(new ConstantExpression(-1)) as ExpressionLite))
                        : search;
                    const lambda = {
                        type: 'function-declaration', name: 'anonymous<' + crypto.randomUUID() + '>', isAsync: false, returnType: undefined,
                        parameters: [{ name: '$a', type: 'parameter-declaration', declaredType: arrayish, mutable: true, optional: false, exported: false, rest: false, initializer: undefined, loc }],
                        body: {
                            statementKind: 'block', loc, statements: [
                                { statementKind: 'variable-declaration', name: '$i', mutable: false, optional: false, exported: false, declaredType: undefined, initializer: index, loc },
                                {
                                    statementKind: 'return', loc, value: at(new TernaryExpression(
                                        at(new BinaryExpression(identifier('$i'), '<', at(new ConstantExpression(0)) as ExpressionLite)) as ExpressionLite,
                                        TernaryOperator.Question,
                                        identifier('undefined'),
                                        at(new MemberExpression(identifier('$a') as any, identifier('$i') as any, false)) as ExpressionLite,
                                    )),
                                },
                            ],
                        },
                        exported: false, generic: undefined, loc,
                    };
                    // (for the ownership checks: the call they see is still `xs.find(f)`)
                    Object.assign(lambda, { rewrittenFrom: 'find' });
                    (expression as { source: unknown }).source = undefined;
                    (expression as { method: unknown }).method = lambda;
                    (expression as { arguments: unknown[] }).arguments = [previous];
                    previous = undefined;
                }
                if (isArray && (name === 'indexOf' || name === 'includes'))
                {
                    const loc = expression.loc;
                    const lambda = {
                        type: 'function-declaration', name: 'anonymous<' + crypto.randomUUID() + '>', isAsync: false, returnType: undefined,
                        parameters: [{ name: '$v', type: 'parameter-declaration', declaredType: undefined, mutable: true, optional: false, exported: false, rest: false, initializer: undefined, loc }],
                        body: { statementKind: 'block', loc, statements: [{ statementKind: 'return', loc, value: { type: 'binary', operator: '===', left: new ParameterExpression('$v'), right: expression.arguments[0], loc } }] },
                        exported: false, generic: undefined, loc,
                        // (only compares: the ownership checks let it see what is searched for)
                        rewrittenFrom: name,
                    };
                    (expression as { method: unknown }).method = Object.assign(Object.create(Object.getPrototypeOf(expression.method)), expression.method, { value: name === 'indexOf' ? 'findIndex' : 'some' });
                    (expression as { arguments: unknown[] }).arguments = [lambda];
                }
            }
            // `xs.flat()` -> `xs.flatMap(v => v)`, an element that is no array being wrapped in one
            if (previous && expression.method.type === ExpressionType.ConstantExpression && expression.arguments.length === 0
                && (expression.method as ConstantExpression<string>).value === 'flat')
            {
                const array = widen(context.getType(previous as ExpressionLite) ?? unknownType) as Type<any>;
                if (isArrayLike(array))
                {
                    (expression as { method: unknown }).method = Object.assign(Object.create(Object.getPrototypeOf(expression.method)), expression.method, { value: 'flatMap' });
                    (expression as { arguments: unknown[] }).arguments = [flattenCallback(arrayElementOf(array), expression.loc)];
                }
            }
            const methodResult = walker.inferType(expression.method as ExpressionLite as LocatedASTNode, context, walker, previous);
            augmentResults(context, methodResult);
            // a computed name (`o["a" + b](x)`) may be replaced by the operator that typed it (a concatenation is a call)
            // the same for a callee an operator hands back as another node (`(hook as Emit)(1)` is `hook`, retyped)
            if ((expression.source || isComputedCallee(expression.method)) && methodResult.success && methodResult.output
                && ![ExpressionType.ConstantExpression, ExpressionType.ParameterExpression].includes((expression.method as { type?: ExpressionType }).type as ExpressionType))
                (expression as { method: unknown }).method = methodResult.output;

            // A lambda whose parameters carry no annotation takes them from the callee's callback parameter
            // (`xs.map(x => x * 2)`); it is inferred after the other arguments, which may bind type parameters.
            const needsContext = (argument: unknown): boolean =>
            {
                const candidate = argument as { type?: string; name?: unknown; parameters?: { declaredType?: unknown }[] };
                return candidate.type === 'function-declaration' && typeof candidate.name === 'string' && candidate.name.startsWith('anonymous<')
                    && !!candidate.parameters?.some(parameter => !parameter.declaredType);
            };
            const contextual: number[] = [];
            for (let argumentIndex = 0; argumentIndex < expression.arguments.length; argumentIndex++)
                if (needsContext(expression.arguments[argumentIndex]!))
                    contextual.push(argumentIndex);
            // a built-in passed where a function is expected (`xs.filter(Boolean)`) stays the runtime function its name stands for
            const builtIns = expression.arguments.map(argument => argument as unknown as { builtinValue?: string; builtinMember?: string });
            if (builtIns.some(argument => argument.builtinValue || argument.builtinMember) && isJavaScriptModule(context))
                calleeSignature(expression, context, previous)?.parameters.forEach((parameter, i) =>
                {
                    const name = builtIns[i]?.builtinValue;
                    // (one with no function behind it, `xs.map(parseFloat)`, is the value: only its calls are rewritten)
                    const behind = (name ? builtInType(name, undefined) : undefined) as { kind?: string; implementation?: string } | undefined;
                    if (parameter.type?.kind === 'function' && builtIns[i] && !(behind?.kind === 'function' && !behind.implementation))
                    {
                        delete builtIns[i].builtinValue;
                        delete builtIns[i].builtinMember;
                    }
                });
            for (let i = 0; i < expression.arguments.length; i++)
            {
                if (contextual.includes(i))
                    continue;
                const newArg = walker.inferType(expression.arguments[i] as ASTNode as LocatedASTNode, context, walker);
                augmentResults(context, newArg);
                if (newArg.output)
                    expression.arguments[i] = newArg.output as any;
            }
            if (contextual.length)
            {
                const callee = calleeSignature(expression, context, previous);
                const names = new Set((callee?.typeParams ?? []).map(param => param.name));
                const bindings = new Map<string, Type<any>>();
                callee?.parameters.forEach((parameter, i) =>
                {
                    const argument = expression.arguments[i] as ExpressionLite | undefined;
                    const argumentType = argument && !contextual.includes(i) ? context.getType(argument) : undefined;
                    if (argumentType)
                        bindTypeParams(parameter.type, argumentType, names, bindings);
                });
                // `Array<P>` named without a base: the class parameters (`T`) of the callback's signature are the receiver's type arguments
                const receiverType = previous ? context.getType(previous) : undefined;
                // (the reference is either the name itself or a wrapper whose base is the name)
                const receiverName = receiverType?.kind === 'typeRef' ? (receiverType.base?.kind === 'typeRef' && !receiverType.base.base ? receiverType.base.name : !receiverType.base ? receiverType.name : undefined) : undefined;
                if (receiverType?.kind === 'typeRef' && receiverType.typeArgs?.length && receiverName)
                {
                    const receiverClass = receiverName === 'Array' ? ArrayClassType : context.lookupVariable(receiverName)?.type;
                    if (receiverClass?.kind === 'class')
                        (receiverClass.typeParams as { name: string }[] | undefined)?.forEach((param, index) =>
                        {
                            if (receiverType.typeArgs![index] && !bindings.has(param.name))
                                bindings.set(param.name, receiverType.typeArgs![index]!);
                        });
                }
                // `f<A, B>(...)`: the explicit type arguments bind the callee's type parameters
                (callee?.typeParams ?? []).forEach((param, index) =>
                {
                    const given = expression.typeArgs?.[index] as Type<any> | undefined;
                    if (given && !bindings.has(param.name))
                        bindings.set(param.name, given);
                });
                for (const i of contextual)
                {
                    let callback = callee?.parameters[i]?.type;
                    // a callback typed by a generic alias of a function type (`SupportedWalk<TPhase, ...>`): the alias expanded with its arguments
                    const aliasName = callback?.kind === 'typeRef' ? callback.name ?? (callback.base?.kind === 'typeRef' ? callback.base.name : undefined) : undefined;
                    if (callback?.kind === 'typeRef' && aliasName)
                    {
                        const expanded = expandFunctionAlias(context, { name: aliasName, typeArgs: (callback.typeArgs ?? []).map(arg => bindings.size ? substituteTypeParams(arg, bindings) : arg) });
                        if (expanded)
                            callback = expanded;
                    }
                    const lambda = expression.arguments[i] as unknown as { parameters: { declaredType?: Type<any>; rest?: boolean }[] };
                    if (callback?.kind === 'function')
                    {
                        coerceBooleanResult(expression.arguments[i] as never, callback.returnType);
                        expectNumberResult(expression.arguments[i] as never, callback.returnType);
                    }
                    if (callback?.kind === 'function')
                        lambda.parameters.forEach((parameter, j) =>
                        {
                            const expected = callback.parameters[j]?.type;
                            if (!parameter.declaredType && expected && (!parameter.rest || callback.parameters[j]!.rest))
                                parameter.declaredType = bindings.size ? substituteTypeParams(expected, bindings) : expected;
                        });
                    const newArg = walker.inferType(expression.arguments[i] as ASTNode as LocatedASTNode, context, walker);
                    augmentResults(context, newArg);
                    if (newArg.output)
                        expression.arguments[i] = newArg.output as any;
                }
            }

            let returnType: Type<any> | undefined;
            // (named element type: natively `FunctionType<any>['parameters']` is not seen as an array)
            let callableParameters: ParamDescriptor<any>[] | undefined;

            if (!expression.source)
            {
                const functionName: string = String(walker.getFunctionName(expression.method));
                if (!functionName)
                {
                    return context.reportUnrecoverableError('cannot find function ', expression.loc);
                }
                const f = context.lookupVariable(functionName);
                let type = f?.type;
                if ((f as { classBinding?: boolean } | undefined)?.classBinding && type?.kind === 'class' && !type.native)
                    return context.reportRecoverableError(`Class constructor ${functionName} cannot be invoked without 'new'`, expression.loc);
                // a lambda called where it is written (`((a) => ...)(x)`): its own inferred type
                // the same for the function another call gives (`make(1)()`) or an array holds (`fs[0]()`)
                if (isComputedCallee(expression.method))
                    type = context.getType(expression.method as ExpressionLite) ?? type;
                if (type?.kind === 'typeRef')
                {
                    if (type.modulePath)
                    {
                        type = exportOfModule(context as never, type.modulePath!, type.name!);
                        if (type)
                        {
                            if ((f?.type as TypeReference<any>).typeArgs?.length)
                                f!.type = context.resolveGenericOf!(type, (f?.type as TypeReference<any>).typeArgs!);
                            else
                                f!.type = type;

                        }
                    }
                    if (type?.kind === 'typeRef' && type.typeArgs?.length)
                    {
                        type = context.resolveGeneric!(type);
                    }
                }
                // an optional callback (`imported?.(x)`): the function it holds; an alias of a function type (`type Hook = (x) => y`): the function itself
                if (type?.kind === 'union')
                {
                    const present = type.members.filter(member => !(member.kind === 'primitive' && (member.name === 'undefined' || member.name === 'null')));
                    if (present.length === 1)
                        type = present[0];
                }
                if (type?.kind === 'typeRef' && (type.name && !type.base || type.base?.kind === 'typeRef')) // (`Same<T>` has its name on the base)
                    type = expandFunctionAlias(context, { name: type.name ?? (type.base as TypeReference<any>).name, typeArgs: type.typeArgs ?? [] }) ?? type;
                if (type?.kind === 'function')
                {
                    type = specializeGenericCall(type, expression, context);
                    returnType = type.returnType;
                    callableParameters = type.parameters;
                }
                if (type?.kind === 'object' && type.callSignatures?.length)
                {
                    const sig = type.callSignatures[0] as FunctionType<any>;
                    returnType = sig.returnType;
                    callableParameters = sig.parameters;
                }
                if (type?.kind === 'class')
                {
                    returnType = context.findOverloadOf!(expression, type.constructors, expression.arguments as ExpressionLite[]).returnType;
                }
                // `f(..)` where `f` is `any`: only the value knows what it takes, the arguments go in as values
                if (!returnType && type?.kind === 'primitive' && type.name === 'any')
                    returnType = anyType;
                // if (type?.kind === 'native' && type.constructors)
                // {
                //     context.findOverload!(expression, type.constructors, ...expression.arguments);
                //     returnType = type;
                // }
                if (!returnType)
                {
                    const calleeModulePath = (type as { modulePath?: string } | undefined)?.modulePath;
                    let calleeDescription = 'not found';
                    if (type)
                        calleeDescription = calleeModulePath ? 'found, from ' + calleeModulePath : 'found';
                    return context.reportRecoverableError(`Unable to infer return type for call expression ${functionName} (callee type: ${calleeDescription})`, expression.loc);
                }
                context.setType(expression, withPredicateFact(expression, returnType!, type, context));
            }
            else
            {
                let sourceType = context.getType(expression.source);
                // an imported VARIABLE is a lazy reference named like the variable (`token.register()`): its declared type, not a class to call statically
                if (sourceType?.kind === 'typeRef' && sourceType.modulePath && !sourceType.base && sourceType.name)
                {
                    const exported = exportOfModule(context as never, sourceType.modulePath, sourceType.name);
                    if (exported && exported.kind !== 'class' && exported.kind !== 'enum' && exported.kind !== 'function')
                        sourceType = exported;
                }
                if (!sourceType)
                    return context.reportUnrecoverableError(
                        `cannot infer the type of the receiver${typeof (expression.source as { name?: unknown }).name === 'string' ? ` '${(expression.source as { name?: string }).name}'` : ''} (unknown global or unsupported expression) calling '${String((expression.method as { value?: unknown }).value)}'`,
                        expression.loc);
                const sourceNameValue = (expression.source as { name?: unknown }).name;
                const sourceName = typeof sourceNameValue === 'string' ? sourceNameValue : undefined;
                const className = sourceType.kind === 'class' || sourceType.kind === 'typeRef'
                    ? sourceType.name
                    : undefined;
                const isStaticAccess = (sourceName !== undefined
                    && (sourceName === className || sourceName === `#${className}` || isClassValue(sourceType)))
                    || (expression.source as ExpressionLite & { value?: unknown }).value === NumberRuntimeMarker;
                // `o[key](args)`: the callee is looked up at run time by a computed name, the result is whatever it returns
                const methodKind = (expression.method as { type?: string }).type;
                if (methodKind !== ExpressionType.ConstantExpression && methodKind !== ExpressionType.ParameterExpression)
                {
                    context.setType(expression, unknownType);
                    return context;
                }
                let member = memberTypeOf(
                    sourceType,
                    (expression.method as ConstantExpression<string>).value,
                    context,
                    expression.loc,
                    isStaticAccess,
                    sourceName === 'super',
                );
                // a member typed by a generic alias of a function type (`walk: SupportedWalk<A, B>`): the alias expanded with its arguments
                if (member?.kind === 'typeRef' && (member.name ?? (member.base as { name?: string } | undefined)?.name))
                {
                    const expanded = expandFunctionAlias(context, { name: member.name ?? (member.base as { name?: string } | undefined)?.name, typeArgs: member.typeArgs ?? [] });
                    if (expanded)
                        member = expanded;
                }
                if (member)
                    context.setType(expression.method, member);

                if (member?.kind === 'function')
                {
                    const callee = specializeGenericCall(member, expression, context);
                    returnType = callee.returnType ?? returnTypeOf(callee);
                    callableParameters = callee.parameters;
                }
                if (member?.kind === 'class')
                {
                    returnType = context.findOverloadOf!(expression, member.constructors, expression.arguments as ExpressionLite[]).returnType;
                }
                // A signature declared in another module may name a class by a bare reference
                // (`ECMAScriptString`); resolve it so implicit casts match the real class.
                if (returnType?.kind === 'typeRef' && !returnType.base && !returnType.modulePath && !returnType.typeArgs?.length && returnType.name)
                {
                    for (const compiled of context.modules.values())
                    {
                        const exported = compiled.output?.exports[returnType.name];
                        if (exported?.kind === 'class')
                        {
                            returnType = exported;
                            break;
                        }
                    }
                }
                // a method of an `any` / `unknown` value (`value?.toString()` with `value: T`): anything goes
                if (!returnType && member?.kind === 'primitive' && (member.name === 'any' || member.name === 'unknown'))
                    returnType = anyType;
                // a method looked up on a union of objects: `any` if one member is `any`, else what the function members return
                if (!returnType && member?.kind === 'union')
                {
                    // (a union of unions: `kind` of `A | B`, each with its own set of literals)
                    const members = member.members.flatMap(leafMembers);
                    const functions = members.filter((candidate): candidate is FunctionType<any> => candidate.kind === 'function');
                    if (members.some(candidate => candidate.kind === 'primitive' && (candidate.name === 'any' || candidate.name === 'unknown')))
                        returnType = anyType;
                    else if (functions.length && functions.length === members.length)
                        returnType = unionOf(functions.map(candidate => candidate.returnType));
                }
                if (!returnType)
                    //     returnType = returnTypeOf()
                    return context.reportRecoverableError(`Unable to infer return type for call expression ${formatType(member)} (method '${String((expression.method as ConstantExpression<string>).value)}' on ${sourceType ? formatType(sourceType) : 'an unknown source'})`, expression.loc);

                // `Object.values(o)` / `Object.entries(o)`: the element type is the common type of the properties
                const methodName = (expression.method as ConstantExpression<string>).value;
                if ((expression.source as { name?: unknown } | undefined)?.name === 'Object' && (methodName === 'values' || methodName === 'entries') && expression.arguments.length === 1)
                {
                    const objectType = widen(context.getType(expression.arguments[0] as ExpressionLite)) as Type<any> | undefined;
                    let valueType: Type<any> | undefined;
                    if (objectType?.kind === 'object')
                    {
                        const candidates = [...objectType.properties.values()].map(property => widen(property.type) as Type<any>)
                            .map(type => type.kind === 'literal' ? type.parent : type);
                        const indexed = objectType.indexSignature?.valueType;
                        // a record of `unknown` / `any` holds tagged boxes whatever narrowing added to its properties
                        if (indexed?.kind === 'primitive' && (indexed.name === 'unknown' || indexed.name === 'any'))
                            valueType = indexed;
                        else if (objectType.indexSignature && !candidates.length)
                            valueType = objectType.indexSignature.valueType;
                        else if (candidates.length && candidates.every(type => typesEqual(type, candidates[0]!)))
                            valueType = candidates[0];
                    }
                    // an `any` object: the keys are strings all the same
                    else if (objectType?.kind === 'primitive' && (objectType.name === 'any' || objectType.name === 'unknown'))
                        valueType = anyType;
                    // an object with property hooks (`Proxy`): its values are what `__get` returns
                    else if ((objectType?.kind === 'typeRef' && objectType.base?.kind === 'class' ? objectType.base : objectType)?.kind === 'class')
                    {
                        const hooked = (objectType?.kind === 'typeRef' ? objectType.base : objectType) as ClassType<any>;
                        if (hooked.instanceType.kind === 'object' && hooked.instanceType.indexSignature)
                            valueType = hooked.instanceType.indexSignature.valueType;
                    }
                    // `Record<string, V>` (an alias applied to its arguments)
                    else if (objectType?.kind === 'typeRef' && objectType.base && objectType.typeArgs?.length)
                    {
                        const applied = context.resolveGenericOf!(objectType.base, objectType.typeArgs) as Type<any>;
                        if (applied.kind === 'object')
                            valueType = applied.indexSignature?.valueType;
                    }
                    if (valueType)
                        returnType = { kind: 'typeRef', name: 'Array', typeArgs: [methodName === 'values' ? valueType : { kind: 'tuple', elements: [{ type: stringType }, { type: valueType }] }] } as Type<any>;
                }

                // `xs.filter(Array.isArray)`: the entries kept are the arrays among the elements
                const predicate = expression.arguments[0] ? context.getType(expression.arguments[0] as ExpressionLite) as { arrayGuard?: boolean } | undefined : undefined;
                if (methodName === 'filter' && predicate?.arrayGuard)
                    returnType = guardedElements(returnType);

                // `m.set(a, b).set(c, d)` on a class that keeps one copy for every reference type (`hiddenConstructorArgumentsOf`):
                // the result stays a reference with its type arguments, as `m` is (the bare specialization would be called with
                // its concrete parameters, where the shared copy takes slots)
                if (returnType?.kind === 'class' && returnType.genericOrigin && returnType.appliedTypeArgs?.length && hiddenConstructorArgumentsOf(returnType.name))
                    returnType = { kind: 'typeRef', name: returnType.name, base: returnType.genericOrigin, typeArgs: returnType.appliedTypeArgs } as Type<any>;

                context.setType(expression, withPredicateFact(expression, returnType, context.getType(expression.method), context));

                // JavaScript passes `undefined` for an argument left out; the typed source has to write it, as in TypeScript
                // (only on a receiver known to be a class or a string: elsewhere the signature found may be a guess)
                const receiver = resolveTypeReference(sourceType, context);
                const knownReceiver = receiver?.kind === 'class' || receiver?.kind === 'literal' || receiver?.kind === 'primitive' && receiver.name === 'string';
                const missing = callableParameters && knownReceiver && !isJavaScriptModule(context) ? missingArgument(expression.arguments, callableParameters) : undefined;
                if (missing)
                    return context.reportRecoverableError(`Missing argument '${String(missing.name)}' in the call of '${String(methodName)}'`, expression.loc);
            }

            if (callableParameters)
            {
                for (let i = 0; i < expression.arguments.length; i++)
                {
                    const argument = expression.arguments[i] as ExpressionLite;
                    // a Set / Map for an `Iterable<T>` parameter: handed over as `values()` / `entries()`
                    const iterable = convertToIterable(argument, context.getType(argument), callableParameters[i]?.type, context, node =>
                    {
                        const inferred = walker.inferType(node as ASTNode as LocatedASTNode, context, walker);
                        augmentResults(context, inferred);
                        return (inferred.output ?? node) as ExpressionLite;
                    });
                    if (iterable)
                    {
                        expression.arguments[i] = iterable as never;
                        continue;
                    }
                    // an argument in the rest position is an element of the rest parameter's array type
                    const restIndex = callableParameters.findIndex(parameter => parameter.rest);
                    const restType = restIndex >= 0 && i >= restIndex ? callableParameters[restIndex]!.type : undefined;
                    const isArrayReference = restType?.kind === 'typeRef' && restType.typeArgs?.length === 1
                        && (restType.name === 'Array' || !!restType.name?.endsWith('[]') || restType.base?.kind === 'class' && restType.base.name === 'Array');
                    const expectedType = restType
                        ? (restIsElement(restType, expression.source, context) ? arrayLayoutOf(restType, context) && restType : isArrayReference ? (restType as { typeArgs: Type<any>[] }).typeArgs[0]
                            : restType.kind === 'class' && restType.name === 'Array' ? restType.appliedTypeArgs?.[0] : undefined)
                        : callableParameters[i]?.type;
                    expression.arguments[i] = insertImplicitCast(
                        argument,
                        context.getType(argument),
                        markElementArgument(argument, expectedType, restType, expression, context),
                        context,
                    ) as never;
                }
            }

            return context;
        })
{
}

/** the first parameter a call leaves without a value although it has no `?`, no default and is not `...rest` */
function missingArgument(args: readonly unknown[], parameters: ParamDescriptor<any>[]): ParamDescriptor<any> | undefined
{
    if (args.some(argument => (argument as { type?: string }).type === 'spread'))
        return undefined;
    const written = parameters[0] && String(parameters[0].name) === 'this' ? parameters.slice(1) : parameters;
    return written.slice(args.length).find(parameter => !parameter.optional && !parameter.rest
        && !(parameter.type?.kind === 'primitive' && parameter.type.name === 'void'));
}

/** `Alias<A, B>` where `type Alias<X, Y> = (..) => ..`: the function type with the arguments substituted (the alias may be declared in a module this one does not import) */
export function expandFunctionAlias(context: TypeInferenceContext<Type<any>>, reference: { name?: string | undefined; typeArgs?: Type<any>[] | undefined }): Type<any> | undefined
{
    const name = reference.name!;
    if (!lookupTypeAliasParams(name) || !resolveDeclared(context, { kind: 'typeRef', name } as Type<any>))
        declareFromAnyModule(context as never, name);
    const params = lookupTypeAliasParams(name) ?? [];
    const target = resolveDeclared(context, { kind: 'typeRef', name } as Type<any>) ?? lookupRegisteredAlias(name);
    if (target?.kind !== 'function')
        return undefined;
    const env = new Map<string, Type<any>>();
    params.forEach((param, index) => { if (reference.typeArgs?.[index]) bindAliasParam(env, param, reference.typeArgs[index]!); });
    return substituteTypeParams(target, env);
}

/** `super(args)` inside a constructor: a call of the base class constructor on `this` (emit reads `superTarget`). */
function inferSuperCall(expression: Located & CallExpression<any, any>, context: TypeInferenceContext<Type<any>>, walker: TypeInferenceAnalyzer<any>): PipelineRunResult<LocatedASTNode>
{
    const self = resolveClassType(context, context.lookupVariable('this')?.type);
    const base = resolveClassType(context, self?.superClass);
    if (!self || !base)
        return context.reportRecoverableError("'super' call outside of a derived class constructor", expression.loc);

    const baseDecl = findClassDeclaration(context, base.name) as (Located & ClassDeclaration<Type<any>>) | undefined;
    const parameters = baseDecl?.constructor?.parameters ?? [];
    // `class B extends A<X>`: bind A's type parameters to X so a generic callback parameter gets concrete types
    const selfDecl = findClassDeclaration(context, self.name);
    const extendsNode = selfDecl?.extends as unknown as { typeParams?: Type<any>[]; typeArgs?: Type<any>[] } | undefined;
    const extendsArgs = extendsNode?.typeParams ?? extendsNode?.typeArgs ?? [];
    const baseBindings = new Map<string, Type<any>>();
    (baseDecl?.types as { name: string }[] | undefined)?.forEach((param, i) => { if (extendsArgs[i]) baseBindings.set(param.name, extendsArgs[i]!); });
    for (let i = 0; i < expression.arguments.length; i++)
    {
        // an unannotated lambda takes its parameter types from the base constructor's callback parameter (`super((input) => ..)`)
        const lambda = expression.arguments[i] as unknown as { type?: string; name?: unknown; parameters?: { declaredType?: Type<any> }[] };
        let callback = parameters[i]?.declaredType;
        let useArgs: Type<any>[] | undefined;
        while (callback?.kind === 'typeRef' && callback.base)
        {
            useArgs ??= callback.typeArgs?.length ? callback.typeArgs as Type<any>[] : undefined;
            callback = callback.base;
        }
        // a generic alias of a function type (`can: Can<N, T>`): expand it with the use's type arguments
        if (callback?.kind === 'typeRef' && callback.name && (useArgs ?? callback.typeArgs)?.length)
        {
            // an alias of ANOTHER module (not imported here, declared lazily): found in the module that declares it
            if (!lookupTypeAliasParams(callback.name) || !resolveDeclared(context, { kind: 'typeRef', name: callback.name } as Type<any>))
                declareFromAnyModule(context as never, callback.name);
            const alias = lookupTypeAliasParams(callback.name);
            const target = resolveDeclared(context, { kind: 'typeRef', name: callback.name } as Type<any>) ?? lookupRegisteredAlias(callback.name);
            if (alias && target?.kind === 'function')
            {
                const args = (useArgs ?? callback.typeArgs) as Type<any>[];
                const env = new Map<string, Type<any>>();
                alias.forEach((param, k) => { if (args[k]) bindAliasParam(env, param, baseBindings.size ? substituteTypeParams(args[k]!, baseBindings) : args[k]!); });
                callback = substituteTypeParams(target, env);
            }
        }
        if (callback && baseBindings.size)
            callback = substituteTypeParams(callback, baseBindings);
        if (lambda.type === 'function-declaration' && typeof lambda.name === 'string' && lambda.name.startsWith('anonymous<') && callback?.kind === 'function')
            lambda.parameters?.forEach((parameter, j) =>
            {
                const expected = callback.parameters[j]?.type;
                // a parameter the base signature leaves as nothing (`never` / `void`) stays unannotated: it is then an `any`
                if (!parameter.declaredType && expected && !(expected.kind === 'primitive' && (expected.name === 'void' || expected.name === 'never')))
                    parameter.declaredType = expected;
            });
        const inferred = walker.inferType(expression.arguments[i] as ASTNode as LocatedASTNode, context, walker);
        augmentResults(context, inferred);
        if (inferred.output)
            expression.arguments[i] = inferred.output as any;
        const argument = expression.arguments[i] as ExpressionLite;
        expression.arguments[i] = insertImplicitCast(argument, context.getType(argument), parameters[i]?.declaredType, context) as never;
    }
    (expression as { superTarget?: string }).superTarget = base.name;
    context.setType(expression, voidType as Type<any>);
    return context;
}


/** `T` in `x: T` / `xs: Array<T>` bound from the argument types (first binding of a name wins) */
export function bindTypeParams(parameter: Type<any>, argument: Type<any>, names: Set<string>, bindings: Map<string, Type<any>>): void
{
    const actual: Type<any> = widen(argument) ?? argument;
    if (parameter.kind === 'typeParam' || parameter.kind === 'typeRef' && !parameter.base && !parameter.typeArgs?.length && parameter.name && names.has(parameter.name))
    {
        const name = (parameter as { name: string }).name;
        if (!bindings.has(name))
            bindings.set(name, actual.kind === 'literal' ? actual.parent : actual);
        return;
    }
    // a callback: `(value: T) => U` against the lambda's own function type
    if (parameter.kind === 'function' && actual.kind === 'function')
    {
        bindTypeParams(parameter.returnType, actual.returnType, names, bindings);
        parameter.parameters.forEach((callbackParameter, i) => { if (actual.parameters[i]) bindTypeParams(callbackParameter.type, actual.parameters[i]!.type, names, bindings); });
        return;
    }
    // `T[]` against an `i32[]` (a `TypedArray<i32>`, whose element is not an argument of the reference): `T` is `i32`
    const layout = parameter.kind === 'typeRef' && parameter.typeArgs?.length === 1 ? arrayLayoutOf(actual, undefined) : undefined;
    if (layout?.raw && layout.element)
        bindTypeParams((parameter as TypeReference<any>).typeArgs![0]!, layout.element, names, bindings);
    else if (parameter.kind === 'typeRef' && actual.kind === 'typeRef' && parameter.typeArgs && actual.typeArgs)
        parameter.typeArgs.forEach((typeArg, i) => { if (actual.typeArgs![i]) bindTypeParams(typeArg, actual.typeArgs![i]!, names, bindings); });
    // `[K, V]` against `[string, number]`
    if (parameter.kind === 'tuple' && actual.kind === 'tuple')
        parameter.elements.forEach((element, i) => { if (actual.elements[i]) bindTypeParams(element.type, actual.elements[i]!.type, names, bindings); });
}

/**
 * Generic function / method call: the type arguments are the explicit ones (`f<number>(x)`) or are
 * inferred from the argument types. Returns the specialized function type (or `fn` when not generic).
 */
function specializeGenericCall(fn: FunctionType<any>, expression: CallExpression<any, any>, context: TypeInferenceContext<any>): FunctionType<any>
{
    if (!fn.typeParams?.length)
        return fn;
    const explicit = (expression.typeArgs ?? []) as Type<any>[];
    const names = new Set(fn.typeParams.map(param => param.name));
    const bindings = new Map<string, Type<any>>();
    fn.typeParams.forEach((param, i) => { if (explicit[i]) bindings.set(param.name, explicit[i]!); });
    fn.parameters.forEach((parameter, i) =>
    {
        const argument = expression.arguments[i] as ExpressionLite | undefined;
        const argumentType = argument ? context.getType(argument) : undefined;
        if (argumentType)
            bindTypeParams(parameter.type, argumentType, names, bindings);
    });
    return specializeFunction(fn, fn.typeParams.map(param => bindings.get(param.name) ?? (param.constraint ?? unknownType)));
}


/** the array `type` without the elements an `Array.isArray` passed as the filter rejects */
function guardedElements(type: Type<any>): Type<any>
{
    const element = isArrayLike(type) ? arrayElementOf(type) : undefined;
    const members = element?.kind === 'union' ? element.members : element ? [element] : [];
    const arrays = members.filter(isArrayLike);
    if (!arrays.length || arrays.length === members.length)
        return type;
    return { kind: 'typeRef', name: 'Array', base: ArrayClassType, typeArgs: [arrays.length === 1 ? arrays[0]! : { kind: 'union', members: arrays }] } as Type<any>;
}

/** `(value) => Array.isArray(value)` */
function arrayGuardFunction(loc: unknown): unknown
{
    const at = <T extends object>(node: T): T => Object.assign(node, { loc });
    const call = at(new CallExpression(at(new ParameterExpression('Array')) as never, at(new ConstantExpression('isArray')) as never,
        [at(new ParameterExpression('$value')) as never] as never, false));
    return {
        type: 'function-declaration', name: 'anonymous<' + crypto.randomUUID() + '>', isAsync: false, returnType: undefined,
        parameters: [{ name: '$value', type: 'parameter-declaration', declaredType: undefined, mutable: true, optional: false, exported: false, rest: false, initializer: undefined, loc }],
        body: { statementKind: 'block', loc, statements: [{ statementKind: 'return', loc, value: call }] },
        exported: false, generic: undefined, loc, arrayGuard: true,
    };
}

/** what `flat` maps each element with: the element itself when it is an array, else an array of it */
function flattenCallback(element: Type<any> | undefined, loc: unknown): unknown
{
    const at = <T extends object>(node: T): T => Object.assign(node, { loc });
    const members = element?.kind === 'union' ? element.members : element ? [element] : [];
    const arrays = members.filter(isArrayLike).length;
    const value = () => at(new ParameterExpression('$v')) as never;
    const wrapped = () => at(Object.assign(new NewExpression(at(new MemberExpression(value(), at(new ConstantExpression(0)) as never, false)) as never), { newType: '[' })) as never;
    // (an element that may or may not be an array is told at run time)
    const unknown = !element || element.kind === 'primitive' && (element.name === 'any' || element.name === 'unknown');
    const result = arrays && arrays === members.length ? value()
        : !arrays && !unknown ? wrapped()
            : at(new TernaryExpression(at(new CallExpression(at(new ParameterExpression('Array')) as never, at(new ConstantExpression('isArray')) as never, [value()] as never, false)) as ExpressionLite,
                TernaryOperator.Question, value(), wrapped()));
    return {
        type: 'function-declaration', name: 'anonymous<' + crypto.randomUUID() + '>', isAsync: false, returnType: undefined,
        parameters: [{ name: '$v', type: 'parameter-declaration', declaredType: undefined, mutable: true, optional: false, exported: false, rest: false, initializer: undefined, loc }],
        body: { statementKind: 'block', loc, statements: [{ statementKind: 'return', loc, value: result }] },
        exported: false, generic: undefined, loc,
    };
}

/** the declared signature of the function a call targets (before generic specialization), if it can be told early */
function calleeSignature(expression: CallExpression<any, any>, context: TypeInferenceContext<any>, previous: (Located & ExpressionLite) | undefined): FunctionType<any> | undefined
{
    if (!expression.source)
    {
        const name = (expression.method as { name?: unknown }).name;
        const type = typeof name === 'string' ? resolveImportedFunction(context, context.lookupVariable(name)?.type) : undefined;
        return type?.kind === 'function' ? type : undefined;
    }
    const sourceType = previous ? context.getType(previous) : undefined;
    const method = (expression.method as { value?: unknown }).value;
    if (!sourceType || typeof method !== 'string')
        return undefined;
    // `Class.method(x => ..)`: the receiver is named like its class (a static method), as in the call itself
    const sourceName = (expression.source as { name?: unknown }).name;
    const isStaticAccess = typeof sourceName === 'string' && (sourceType.kind === 'class' || sourceType.kind === 'typeRef') && (sourceName === sourceType.name || sourceName === `#${sourceType.name}` || isClassValue(sourceType));
    const member = memberTypeOf(sourceType, method, context, expression.loc!, isStaticAccess);
    return member?.kind === 'function' ? member : undefined;
}




/** a union listing the same type several times is that type */
function oneOf(type: Type<any>): Type<any>
{
    return type.kind === 'union' && type.members.length && type.members.every(member => typesEqual(member, type.members[0]!)) ? type.members[0]! : type;
}

/** a callee that is itself an expression giving the function, not the name of one */
export function isComputedCallee(method: unknown): boolean
{
    const type = (method as { type?: unknown }).type;
    // (an operator's result as well: `(hook as Emit)(1)`, `(a || b)(1)`)
    return type === 'function-declaration' || type === ExpressionType.CallExpression || type === ExpressionType.MemberExpression
        || type === ExpressionType.BinaryExpression || type === ExpressionType.TernaryExpression;
}

/** `fs[0](x)` / `fs[i](x)` parse as the call of a method of `fs`: on an array, the callee is the element */
function calleeFromElement(expression: any, context: TypeInferenceContext<any>, walker: TypeInferenceAnalyzer<any>): void
{
    const key = expression.method as { type?: unknown; value?: unknown; name?: unknown };
    // `C.field(x)`, a static field holding a function: the callee is what the field holds
    const owner = (expression.source as { name?: unknown } | undefined)?.name;
    const ownerType = typeof owner === 'string' ? context.lookupVariable(owner)?.type : undefined;
    if (ownerType?.kind === 'class' && ownerType.name === owner && typeof key.value === 'string' && ownerType.staticFields?.has(key.value))
    {
        augmentResults(context, walker.inferType(expression.source as ASTNode as LocatedASTNode, context, walker));
        expression.method = Object.assign(new MemberExpression(expression.source, expression.method, false), { loc: expression.loc });
        expression.source = undefined;
        return;
    }
    const numeric = typeof key.value === 'number';
    if (!expression.source || !numeric && key.type === ExpressionType.ConstantExpression)
        return;
    augmentResults(context, walker.inferType(expression.source as ASTNode as LocatedASTNode, context, walker));
    const sourceType = widen(context.getType(expression.source as ExpressionLite));
    if (!sourceType || sourceType.kind !== 'tuple' && !isArrayLike(sourceType))
        return;
    if (!numeric && key.type === ExpressionType.ParameterExpression)
    {
        let index = widen(context.lookupVariable(String(key.name))?.type);
        if (index?.kind === 'literal')
            index = index.parent;
        if (index?.kind !== 'primitive' || index.name !== 'number')
            return;
    }
    expression.method = Object.assign(new MemberExpression(expression.source, expression.method, false), { loc: expression.loc });
    expression.source = undefined;
}

/** an array reference or class; a union of them (the same member read through several union parts) counts too */
function isArrayLike(type: Type<any>): boolean
{
    if (type.kind === 'union')
        return type.members.length > 0 && type.members.every(member => isArrayLike(member));
    return (type.kind === 'typeRef' && (type.name === 'Array' || !!type.name?.startsWith('Array<') || !!type.name?.endsWith('[]')))
        || (type.kind === 'class' && type.name === 'Array');
}

function arraySourceName(expression: { source?: unknown }): boolean
{
    const source = expression.source as { type?: string; name?: unknown } | undefined;
    return source?.type === ExpressionType.ParameterExpression && source.name === 'Array';
}

/** the members of a union, those of the unions among them included */
function leafMembers(type: Type<any>): Type<any>[]
{
    return type.kind === 'union' ? type.members.flatMap(member => leafMembers(member)) : [type];
}

/**
 * `isValue(x)` where `isValue(value: ..): value is LLVMIRValue`: the call says what its argument is, as `x instanceof C` does. The return
 * type as written is the `is` operator's node (`value is LLVMIRValue`): its operator's `narrow` hook makes the fact, on the argument passed
 * for the parameter it names (`if (!isValue(x)) return;` then has `x` an `LLVMIRValue`). The call's own type stays what it was.
 */
/** an operator's `narrow` hook (`BaseOperator.narrow`) */
type NarrowHook = (left: Type<any>, right: Type<any> | undefined, leftKey: PropertyKey | undefined, rightKey: PropertyKey | undefined) => Type<any> | undefined;

function withPredicateFact(expression: CallExpression<any, any>, returnType: Type<any>, callee: Type<any> | undefined, context: TypeInferenceContext<Type<any>>): Type<any>
{
    const guard = returnType as unknown as { operator?: string; left?: { name?: unknown }; right?: Type<any>; overloads?: { narrow?: unknown }[] };
    const predicate = returnType?.kind === 'predicate' ? returnType : undefined;
    const paramName = predicate ? predicate.paramName : guard?.operator === 'is' && typeof guard.left?.name === 'string' ? guard.left.name : undefined;
    const guarded = predicate ? predicate.type : guard?.operator === 'is' ? guard.right : undefined;
    if (paramName === undefined || !guarded)
        return returnType;
    const parameters = callee?.kind === 'function' ? callee.parameters : undefined;
    const named = parameters ? parameters.findIndex(parameter => parameter.name === paramName) : -1;
    const argument = expression.arguments[named >= 0 ? named : 0] as ExpressionLite | undefined;
    const key = argument ? narrowKeyOf(argument) : undefined;
    const current = argument ? widen(context.getType(argument)) : undefined;
    if (!key || !current)
        return returnType;
    // an `unknown` / `any` value stays one: it is a boxed value whatever the guard says, read dynamically (`isObject(v): v is Record<..>`
    // on a class instance would otherwise read it as a plain object)
    if (current.kind === 'primitive' && (current.name === 'unknown' || current.name === 'any'))
        return returnType;
    if (predicate)
        return wrapNarrow(returnType, [predicateFact(key, current, guarded)]) ?? returnType;
    let narrow: NarrowHook | undefined = undefined;
    for (const overload of guard.overloads ?? [])
        if (typeof overload.narrow === 'function')
            narrow = overload.narrow as unknown as NarrowHook;
    const facts = narrow ? factsOf(narrow(current, guarded, key, undefined)) : [];
    return facts.length ? wrapNarrow(returnType, facts) ?? returnType : returnType;
}
