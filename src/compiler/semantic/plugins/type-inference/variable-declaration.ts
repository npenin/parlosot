import { asDestructured } from '../../../plugins/ecmascript-base/written-iteration.js';
import { arrayElementOf } from './_types.js';
import { isJavaScriptModule } from './_javascript.js';
import { reachDeclaration } from './_later-in-list.js';
import { wasInferredEarly } from './_pending.js';
import { writeUnwrittenTypes } from './_unwritten-parameter.js';
import { ExpressionType } from '../../../../parser/expressions/expression-type.js';
import { adoptDeclaredTypeArguments } from './_contextual.js';
import { contextualizeLambdas, contextualizeObjectLiteral } from './_implicit-casts.js';
import { resolveTypeQuery } from './member.js';
import type { TypeInferenceAnalyzer } from '../type-inference.js';
import type { VariableDeclaration } from '../../../../parser/statements/index.js';
import type { TypeInferenceContext } from '../type-inference.js';
import { extendWalker } from '../../../../pipeline/types.js';
import type { Located, LocatedASTNode } from '../../../../shared/extensions.js';
import { augmentResults } from '../../../../pipeline/runner.js';
import { anyType, neverType, numberType, voidType, type Type } from './_types.js';
import type { LLVMIRType } from '../../../../llvm-adapter/llvm-ir-ast.js';
import type { ConstantExpression, ExpressionLite, NewExpression, ParameterExpression } from '../../../../parser/expressions/index.js';
import { typesEqual } from './_type-match.js';

export const BaseFactory = function <TNative>()
{

    return extendWalker<'inferType', TypeInferenceContext<TNative>, LocatedASTNode, Located & VariableDeclaration<TNative>, LocatedASTNode, LocatedASTNode, Located & ExpressionLite, TypeInferenceAnalyzer<any>>('inferType',
        function (expression: LocatedASTNode): expression is Located & VariableDeclaration<any>
        {
            return 'statementKind' in expression && expression.statementKind === 'variable-declaration';
        },
        function (
            statement: Located & VariableDeclaration<TNative>,
            context: TypeInferenceContext<TNative>,
            walker: TypeInferenceAnalyzer<any>
        )
        {
            // already inferred on demand by an earlier use (module-level variable referenced before its declaration)
            if (wasInferredEarly(context as never, statement))
                return context;
            reachDeclaration(context as never, statement);
            // `const f = (x: A): R => ... f(..)`: the signature is written out, so the body can call `f` before the declaration is complete
            const arrow = statement.initializer as unknown as { type?: string; parameters?: { declaredType?: Type<TNative> }[]; returnType?: Type<TNative>; body?: unknown } | undefined;
            // plain JavaScript, a function that names itself (function-hoisting.ts): what is not written is `any`, known before the body
            if ((statement as { selfReferencing?: boolean }).selfReferencing && arrow?.type === 'function-declaration' && isJavaScriptModule(context))
                writeAnySignature(arrow as never);
            // (no written return type: a body that never returns a value returns `void`, which is enough for a recursive call such as `xs.forEach(visit)`)
            const earlyReturnType = arrow?.returnType ?? (arrow?.type === 'function-declaration' && returnsNoValue(arrow.body) ? voidType as Type<TNative> : undefined);
            if (typeof statement.name === 'string' && arrow?.type === 'function-declaration' && earlyReturnType && arrow.parameters?.every(parameter => parameter.declaredType))
                context.registerVariable({
                    name: statement.name,
                    type: { kind: 'function', parameters: arrow.parameters.map(parameter => ({ ...(parameter as object), type: parameter.declaredType! })) as never, returnType: earlyReturnType } as Type<TNative>,
                    mutable: !!statement.mutable,
                    exported: !!statement.exported,
                });
            if (statement.initializer)
            {
                contextualizeLambdas(statement.initializer as ExpressionLite, statement.declaredType as Type<any> | undefined, context);
                const initializer = walker.inferType(statement.initializer, context, walker);
                augmentResults(context, initializer)
                if (initializer.success && initializer.output)
                    statement.initializer = initializer.output as Located & ExpressionLite;
                const taken = (statement as { takenElements?: number }).takenElements;
                if (taken !== undefined && !statement.declaredType)
                    statement.initializer = asDestructured(statement.initializer, taken, context, node =>
                    {
                        const inferred = walker.inferType(node as LocatedASTNode, context, walker);
                        augmentResults(context, inferred);
                        return (inferred.output ?? node) as ExpressionLite;
                    }) as Located & ExpressionLite;
            }

            // `const later: typeof node.items = []`: the type of that value, known here
            const queried = resolveTypeQuery(statement.declaredType, context);
            if (queried)
                (statement as { declaredType?: Type<TNative> }).declaredType = queried as Type<TNative>;

            const declaredType = statement.declaredType;
            adoptDeclaredTypeArguments(context, statement.initializer as ExpressionLite | undefined, declaredType as Type<any> | undefined);
            contextualizeObjectLiteral(statement.initializer as ExpressionLite | undefined, declaredType as Type<any> | undefined, context);
            let inferredType = declaredType
                ?? (statement.initializer ? context.getType(statement.initializer) : undefined)
                // `let x;` (no annotation, no value): whatever is assigned later
                ?? (!statement.initializer && typeof statement.name === 'string' ? anyType as Type<TNative> : undefined);
            // `let x = 1` is a mutable `number`, not the literal type `1`
            if (!declaredType && statement.mutable && inferredType?.kind === 'literal')
                inferredType = inferredType.parent;
            // ... and `let x = c ? "a" : "b"` is a `string`, not `"a" | "b"`
            else if (!declaredType && statement.mutable && inferredType?.kind === 'union'
                && inferredType.members.length && inferredType.members.every(member => member.kind === 'literal' && member.parent.kind === 'primitive'
                    && member.parent.name === (inferredType as typeof inferredType & { members: { parent: { name: string } }[] }).members[0]!.parent.name))
                inferredType = (inferredType.members[0] as { parent: Type<TNative> }).parent;

            // plain JavaScript: a value of a type the inference cannot name is held as any
            if (!inferredType && isJavaScriptModule(context))
                inferredType = anyType as Type<TNative>;
            // ... and so is an array written `[]`: nothing says what it will hold
            const held = !declaredType && inferredType ? arrayElementOf(inferredType as Type<any>) : undefined;
            if (held?.kind === 'primitive' && held.name === neverType.name && isJavaScriptModule(context))
                inferredType = anyType as Type<TNative>;
            if (!inferredType)
                return context.reportRecoverableError('Could not infer type for variable declaration', statement.loc);
            switch (typeof statement.name)
            {
                case 'string':
                    context.registerVariable({
                        name: statement.name,
                        type: inferredType,
                        mutable: !!statement.mutable,
                        exported: !!statement.exported,
                    });
                    break;
                case 'object':
                    {
                        const multiple = statement.name as NewExpression<any>;
                        switch (multiple.newType)
                        {
                            case '[':
                                {
                                    if (inferredType.kind !== 'tuple' && (inferredType.kind !== 'object' || typesEqual(inferredType.indexSignature?.keyType, numberType)))
                                        return context.reportRecoverableError('To use \'[\' destructuring, you need your source to be either a tuple or an object with numbered index signature');

                                    for (const v of multiple.init)
                                    {
                                        if (inferredType.kind === 'tuple')
                                            context.registerVariable({
                                                name: (v.member as ParameterExpression<any>).name,
                                                type: inferredType.elements[(v.source as ConstantExpression<number>).value]!.type,
                                                mutable: !!statement.mutable,
                                                exported: false,
                                            });
                                        else
                                            context.registerVariable({
                                                name: (v.member as ParameterExpression<any>).name,
                                                type: inferredType.indexSignature!.valueType,
                                                mutable: !!statement.mutable,
                                                exported: false,
                                            });
                                    }
                                }
                            case '{': {
                            }
                        }
                    }
            }

            context.setType(statement, inferredType);
            if (statement.initializer)
            {
                const own = context.getType(statement.initializer) as Type<any> | undefined;
                rememberArrayType(statement.initializer, own);
                // `const m: any = xs.map(..)`, `const n: any = s.indexOf("b")`: the call still gives an array or a number, which is
                // boxed where it is stored (a literal, on the other hand, is built as what it is declared)
                // (so does `new Map<K, V>()`: its type arguments say how it works)
                const kind = (statement.initializer as { type?: unknown }).type;
                const keepsOwnType = holdsAnything(inferredType as Type<any>) && !!own
                    && (kind === ExpressionType.CallExpression && !holdsAnything(own)
                        || kind === ExpressionType.Instantiate && own.kind === 'typeRef' && !!own.typeArgs?.length);
                if (keepsOwnType)
                    (statement as { keepsOwnType?: boolean }).keepsOwnType = true;
                else
                    context.setType(statement.initializer, inferredType);
            }

            return context.pass(statement);
        });
}

export class TypeInferenceVariableDeclarationWalkerPlugin
    extends BaseFactory<any>()
{

}

export class LLVMSemanticVariableDeclarationWalkerPlugin
    extends BaseFactory<LLVMIRType>()
{

}

/** `any` or `unknown`: what is stored there is boxed */
function holdsAnything(type: Type<any>): boolean
{
    return type.kind === 'primitive' && (type.name === 'any' || type.name === 'unknown');
}

/** an array expression typed over by what it is stored into (`const a: any = xs`) keeps its own type, for `array-kinds.ts` */
function rememberArrayType(node: object, type: Type<any> | undefined): void
{
    if (type && arrayElementOf(type))
        (node as { ownArrayType?: Type<any> }).ownArrayType ??= type;
}

/** `any` for every unwritten parameter type and return type (`void` for a body that returns no value) */
function writeAnySignature(fn: { parameters?: { declaredType?: Type<any> }[]; returnType?: Type<any>; body?: unknown; isAsync?: boolean; isGenerator?: boolean }): void
{
    if (fn.isAsync || fn.isGenerator)
        return;
    writeUnwrittenTypes(fn.parameters);
    fn.returnType ??= (returnsNoValue(fn.body) ? voidType : anyType) as Type<any>;
}

/** whether a function body has no `return <value>` (nested functions have their own returns) */
function returnsNoValue(node: unknown, seen: Set<object> = new Set()): boolean
{
    if (typeof node !== 'object' || node === null || seen.has(node))
        return true;
    seen.add(node);
    const candidate = node as { statementKind?: string; type?: string; value?: unknown; kind?: string };
    // (a type is no statement: type objects are shared and may refer to themselves)
    if (typeof candidate.kind === 'string')
        return true;
    if (candidate.statementKind === 'return')
        return candidate.value === undefined;
    if (candidate.type === 'function-declaration' || candidate.statementKind === 'class-declaration')
        return true;
    for (const [key, child] of Object.entries(node))
    {
        if (key === 'loc' || key === 'parent' || key === 'declaredType' || key === 'overloads')
            continue;
        if (Array.isArray(child))
        {
            for (const item of child)
                if (!returnsNoValue(item, seen))
                    return false;
        }
        else if (typeof child === 'object' && child !== null && !returnsNoValue(child, seen))
            return false;
    }
    return true;
}
