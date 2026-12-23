import { collectionAsArray } from '../compiler/semantic/plugins/type-inference/_implicit-casts.js';
/**
 * TypeScript Extension
 * 
 * Provides TypeScript/ECMAScript features:
 * - Member access (. operator)
 * - Indexer access ([] operator)
 * - Call expressions (function calls)
 * - New expressions (constructor calls)
 * - Type casting (as operator)
 * - Non-null assertion (! operator)
 * - Bitwise operators: &, |, ^, ~
 * - Increment/Decrement: ++, --
 * - ECMAScript operators: typeof, void, delete, instanceof, ?.
 * - String literals: single-quoted, backtick
 * - Statements: class, interface, type alias, enum, import, export
 */

// String plugins
import { emitInOperator, emitInstanceofOperator } from '../compiler/plugins/operator-emit/membership.js';
import { isTypeParamName } from '../compiler/semantic/plugins/type-inference/_inheritance.js';
import { widen } from '../compiler/semantic/plugins/type-inference/_narrowing.js';
import { SingleQuotedStringPlugin, BacktickStringPlugin, DoubleQuotedTypeStringPlugin, SingleQuotedTypeStringPlugin, BacktickTypeStringPlugin, DoubleQuotedTypeDefinitionStringPlugin, SingleQuotedTypeDefinitionStringPlugin, BacktickTypeDefinitionStringPlugin } from '../parser/plugins/string-plugin.js';

// Member access and call expressions
import { MemberPlugin } from '../parser/plugins/member-plugin.js';
import { IndexerPlugin } from '../parser/plugins/indexer-plugin.js';
// import { CallPlugin } from '../parser/plugins/call-plugin.js';
import { ternaryConditionOperator, TernaryPlugin } from '../parser/plugins/ternary-plugin.js';
import { NewPlugin } from '../parser/plugins/new-plugin.js';
// import { AsOperatorPlugin } from '../parser/plugins/as-operator-plugin.js';
import { NonNullAssertionPlugin } from '../parser/plugins/non-null-assertion-plugin.js';
import { stringOperators as stringOperators } from '../compiler/plugins/ecmascript-base/string.operators.js'
import { bigintOperators } from '../compiler/plugins/ecmascript-base/bigint.operators.js';
import { booleanOperators as booleanOperators } from "../compiler/plugins/ecmascript-base/boolean.js";
import { intersectionOperator } from "../parser/plugins/type/intersection-plugin.js";
import { unionOperator, prefix as prefixUnionOperator } from "../parser/plugins/type/union-plugin.js";
import { narrowingOperators as narrowingOperators } from '../compiler/semantic/plugins/type-inference/_narrowing.js'

// Bitwise operators
// import { BitwiseAndOperatorPlugin } from '../compiler/plugins/operators/bitwise-and.js';
// import { BitwiseOrOperatorPlugin } from '../compiler/plugins/operators/bitwise-or.js';
// import { BitwiseXorOperatorPlugin } from '../compiler/plugins/operators/bitwise-xor.js';
// import { BitwiseNotOperatorPlugin } from '../compiler/plugins/operators/bitwise-not.js';

// Increment/Decrement
// import { PreIncrementOperatorPlugin, PostIncrementOperatorPlugin } from '../compiler/plugins/operators/increment.js';
// import { PreDecrementOperatorPlugin, PostDecrementOperatorPlugin } from '../compiler/plugins/operators/decrement.js';

// ECMAScript operators
import { TypeofOperatorPlugin } from '../compiler/plugins/ecmascript/typeof-operator.js';
// import { OptionalChainingPlugin } from '../compiler/plugins/ecmascript/optional-chaining.js';
// import { MandatoryPlugin, MandatoryChainingPlugin } from '../compiler/plugins/ecmascript/mandatory-chaining.js';
// import { InstanceofOperatorPlugin } from '../compiler/plugins/operators/instanceof.js';

import { emitTypeofName } from '../compiler/llvm/plugins/parser/typeof-emit.js';
import { emitThrow } from '../compiler/llvm/plugins/statements/try-emit.js';
import type { LLVMCodeGenContext } from '../compiler/llvm/codeGenContext.js';
import type { LLVMIRValue } from '../llvm-adapter/llvm-ir-ast.js';

import { ConstantExpression } from '../parser/expressions/constant-expression.js';

// Statement plugins
import { ClassDeclarationPlugin } from '../compiler/plugins/statements/class-declaration.js';
import { ClassExpressionPlugin, liftClassExpressions } from '../compiler/plugins/statements/class-expression.js';
import { liftLocalClasses } from '../compiler/plugins/statements/local-classes.js';
import { ModuleScheduler } from '../compiler/module-scheduler.js';
import { ClassPropertyPlugin } from '../compiler/plugins/statements/class-property.js';
import { ClassIndexSignaturePlugin } from '../compiler/plugins/statements/class-index-signature.js';
import { ClassMethodPlugin } from '../compiler/plugins/statements/class-method.js';
import { ClassAccessorPlugin } from '../compiler/plugins/statements/class-accessor.js';
import { InterfaceDeclarationPlugin } from '../compiler/plugins/ecmascript/interface-declaration.js';
import { TypeAliasDeclarationPlugin } from '../compiler/plugins/ecmascript/type-alias-declaration.js';
import { EnumDeclarationPlugin } from '../compiler/plugins/statements/enum-declaration.js';
import { ImportDeclarationPlugin } from '../compiler/plugins/statements/import-declaration.js';
import { ExportDeclarationPlugin } from '../compiler/plugins/statements/export-declaration.js';
import type { Extension } from '../shared/extension-loader.js';
import { MultiLineComment, SingleLineComment } from '../compiler/plugins/ecmascript/comment.js';
import { TypeNamePlugin } from '../parser/plugins/type/named-type-plugin.js';
// import { TypeUnionPlugin } from '../parser/plugins/type/union-plugin.js';
import { TypeParenthesisPlugin } from '../parser/plugins/parenthesis-plugin.js';
import { ArrayTypePlugin } from '../parser/plugins/type/array-plugin.js';
import { NewArrayPlugin, NewObjectPlugin } from '../parser/plugins/json-plugin.js';

import { AsExpressionWalkerPlugin, InstantiateExpressionWalkerPlugin } from '../compiler/semantic/plugins/expressions/AsExpressionWalkerPlugin.js';
import { TernaryWalkerPlugin } from '../compiler/semantic/plugins/expressions/TernaryWalkerPlugin.js';
import { AsOperatorWalkerPlugin, CallWalkerPlugin, MemberWalkerPlugin } from '../compiler/semantic/plugins/parser/index.js';
import { TypeAliasDeclarationWalkerPlugin } from '../compiler/semantic/plugins/statements/TypeAliasDeclarationWalkerPlugin.js';
import { EnumDeclarationWalkerPlugin } from '../compiler/semantic/plugins/statements/EnumDeclarationWalkerPlugin.js';
import { ExportDeclarationWalkerPlugin } from '../compiler/semantic/plugins/statements/ExportDeclarationWalkerPlugin.js';
import { ImportDeclarationWalkerPlugin } from '../compiler/semantic/plugins/statements/ImportDeclarationWalkerPlugin.js';
// import { ArrayTypeExpressionWalkerPlugin, TypeExpressionWalkerPlugin, UnionTypeExpressionWalkerPlugin } from '../compiler/semantic/plugins/index.js';
import { NewExpressionWalkerPlugin } from '../compiler/semantic/plugins/expressions/NewExpressionWalkerPlugin.js';
import { CommentWalkerPlugin } from '../compiler/semantic/plugins/expressions/comment-walker-plugin.js';
import { ImportResolverAnalyzer, TypeInferenceAnalyzer } from '../compiler/index.js';
import { TypeGenericPlugin } from '../parser/plugins/type/generic-plugin.js';
// import { TypeIntersectionPlugin } from '../parser/plugins/type/intersection-plugin.js';
import { TypeNewObjectPlugin } from '../parser/plugins/type/json-plugin.js';
import { operatorPlugin, operatorPluginOf } from '../shared/operator-registry.js';
import { AsExpression } from '../parser/plugins/as-operator-plugin.js';
import { ExpressionType, MemberExpression, TernaryExpression, UnaryExpression, type ExpressionLite, type TypedExpression } from '../parser/expressions/index.js';
import type { Located, MaybeLocated } from '../shared/extensions.js';
import { anyType, booleanType, BuiltInTypes, MandatoryType, neverType, nullType, numberType, stringType, undefinedType, unknownType, voidType, type DelimitedOperator, type Operator, type Type, type UnionType } from '../compiler/semantic/plugins/type-inference/_types.js';
import { isAssignableTo, typesEqual, unionOf } from '../compiler/semantic/plugins/type-inference/_type-match.js';
import { markHeldStructurally } from '../compiler/semantic/plugins/type-inference/_structural.js';
import { LambdaPlugin } from '../compiler/plugins/ecmascript/lambda.js';
import { TypeDefinitionGenericPlugin } from '../parser/plugins/type-definition/generic-plugin.js';
import { TypeDefinitionNamePlugin } from '../parser/plugins/type-definition/named-type-plugin.js';
import { TypeDefinitionNewObjectPlugin } from '../parser/plugins/type-definition/json-plugin.js';
import { ArrayTypeDefinitionPlugin } from '../parser/plugins/type-definition/array-plugin.js';
import type { BlockStatement, FunctionDeclaration } from '../parser/statements/index.js';
import { narrowKeyOf } from '../compiler/plugins/serialize/index.js';
import { AnonymousConstructorTypePlugin } from '../compiler/plugins/ecmascript/anonymous-constructor-type.js';
import { LambdaTypePlugin } from '../compiler/plugins/ecmascript/lambda-type.js';
import { RegexPlugin } from '../parser/plugins/regex-plugin.js'
import { callOperator, optionalCallOperator } from '../parser/plugins/call-plugin.js';
import { genericCallOperator, instantiationOperator } from '../parser/plugins/call-plugin.js';
import { DelimitedPlugin } from '../parser/plugins/delimited-plugin.js';
import { DynamicImportPlugin } from '../parser/plugins/dynamic-import-plugin.js';
import { SpreadWalkerPlugin } from '../compiler/semantic/plugins/expressions/spread-walker-plugin.js';

/**
 * TypeScript extension - TypeScript/ECMAScript language features.
 */
import { registerImplicitImport } from '../compiler/runtime-classes.js';
import { runtimeFile } from '../shared/source-root.js';

// The ECMAScript runtime is only pulled in when this extension is used (never from the core).
/** what a promise typed as written (`Promise<T>`, the result of a method) holds */
function writtenAwaitedType(type: Type<any> | undefined): Type<any> | undefined
{
    const written = type as { kind?: string; name?: string; base?: { name?: string }; typeArgs?: Type<any>[] } | undefined;
    if (written?.kind !== 'typeRef' || (written.name ?? written.base?.name) !== 'Promise')
        return undefined;
    const element = written.typeArgs?.[0];
    return element && !(element.kind === 'primitive' && (element.name === 'void' || element.name === 'any')) ? element : undefined;
}

registerImplicitImport({ name: 'Reflect', from: runtimeFile('reflect.tsn'), when: 'used' });
registerImplicitImport({ name: 'Proxy', from: runtimeFile('proxy.tsn'), when: 'used' });

/** is the type written after `as` a `Map` or a `Set` (alone or in a union)? */
function namesCollection(written: unknown): boolean
{
    // (`Map<K, V>` is a reference to the class, `base`, with its arguments)
    const type = written as { name?: unknown; base?: { name?: unknown }; members?: unknown[] } | undefined;
    const name = type?.name ?? type?.base?.name;
    if (name === 'Map' || name === 'Set' || name === 'ReadonlyMap' || name === 'ReadonlySet')
        return true;
    const members: unknown[] = type?.members ?? [];
    return members.some(member => namesCollection(member));
}

export const TypeScriptExtension: Extension<any> = {
    metadata: {
        name: 'typescript',
        version: '1.0.0',
        description: 'TypeScript/ECMAScript features: classes, interfaces, member access, etc.',
    },
    /**
     * Return all TypeScript extension plugins.
     */
    plugins: [
        new CommentWalkerPlugin(),
        // String literals
        new SingleQuotedStringPlugin(),
        new BacktickStringPlugin(),
        new DoubleQuotedTypeStringPlugin(),
        new SingleQuotedTypeStringPlugin(),
        new BacktickTypeStringPlugin(),
        new DoubleQuotedTypeDefinitionStringPlugin(),
        new SingleQuotedTypeDefinitionStringPlugin(),
        new BacktickTypeDefinitionStringPlugin(),
        new SpreadWalkerPlugin(),
        new ImportResolverAnalyzer(),
        new RegexPlugin(),
        operatorPluginOf(stringOperators),
        operatorPluginOf(bigintOperators),
        operatorPluginOf(booleanOperators),
        // Member access and calls
        new MemberPlugin(),
        // new IndexerPlugin(),
        // new CallPlugin(),
        new DelimitedPlugin(),
        new DynamicImportPlugin<any>(),
        new TernaryPlugin(),
        new NewPlugin(),
        new LambdaPlugin(),
        operatorPlugin({
            operator: 'await',
            tokenType: 'keyword',
            kind: 'function',
            type: 'prefix',
            associativity: 'right',
            parameters: [{ name: 'exp', type: anyType }],
            parsingModes: ['expressions'],
            // binds like the other unary operators: `await a + b` adds to what was awaited
            precedence: 90,
            returnType: anyType,
            replace(context, node)
            {
                // the hook is handed the unary expression itself, not what it applies to
                const exp = (node as { type?: string }).type === 'unary' ? (node as unknown as UnaryExpression).operand as typeof node : node;
                if (!context.functionStack?.at(-1)?.modifiers.isAsync)
                    context.reportRecoverableError('await can be used only in the context of async', exp.loc);
                // what an `async` function's promise is known to hold (see its inference); the rewrite casts to it
                const awaited = Object.assign(new UnaryExpression(exp, 'await'), { loc: node.loc }) as UnaryExpression & { awaitedType?: unknown };
                const promise = (context as unknown as { getType(node: unknown): Type<any> | undefined }).getType(exp);
                awaited.awaitedType = (promise as { awaitedType?: unknown } | undefined)?.awaitedType ?? writtenAwaitedType(promise);
                // the first inference already has to see it: what is done with the value is decided there
                if (awaited.awaitedType)
                    (context as unknown as { setType(node: unknown, type: unknown): void }).setType(awaited, awaited.awaitedType);
                return awaited as never;
            }
        }, {
            operator: '[,]',
            tokenType: ['operator'],
            type: 'delimited',
            associativity: 'left',
            parsingModes: ['expressions', 'type'],
            precedence: 100,
            kind: 'function',
            typeParams: [
                { kind: 'typeParam', name: 'TIn' },
                { kind: 'typeParam', name: 'TMember' }
            ],
            parameters: [
                {
                    name: 'source',
                    type: {
                        kind: 'typeRef',
                        name: 'TIn',
                    },
                    optional: false,
                    rest: false,
                },
                {
                    name: 'member',
                    type: {
                        kind: 'typeRef',
                        name: 'TMember'
                    },
                    optional: false,
                    rest: false,
                }
            ],
            returnType: unknownType,
            parse(context, source, member)
            {
                // `T['key']` in a type position is an indexed access type (approximated by `any`)
                if ((context as { currentMode?: string }).currentMode === 'type')
                {
                    // `Ctx['tokens']`: resolved later, where the declarations are known (`resolveDeclared`); anything else stays `any`
                    const owner = source as unknown as { kind?: string; name?: string };
                    const key = member as unknown as { kind?: string; value?: unknown };
                    if (owner?.kind === 'typeRef' && typeof owner.name === 'string' && key?.kind === 'literal' && typeof key.value === 'string')
                        return { kind: 'typeRef', name: `${owner.name}['${key.value}']`, indexedAccess: { source: source, key: key.value } } as never;
                    return { kind: 'primitive', name: 'any' } as never;
                }
                return new MemberExpression(source, member, false);
            },
            narrow(leftType, _, _leftKey, rightKey)
            {
                if (leftType.kind === 'object')
                    return leftType.properties.get(rightKey!)?.type;
            }
        } as DelimitedOperator<any, MaybeLocated & TypedExpression<any>>, {
            operator: 'as',
            type: 'infix',
            tokenType: 'keyword',
            associativity: 'left',
            parsingModes: ['expressions'],
            precedence: 50,
            kind: 'function',
            associative: false,
            commutative: false,
            distributive: false,
            typeParams: [
                { kind: 'typeParam', name: 'TIn' },
                { kind: 'typeParam', name: 'TOut' }
            ],
            replace(context, left, right)
            {
                // `x as const` keeps the (literal) type the value already has
                if ((right as any)?.kind === 'typeRef' && (right as any)?.name === 'const')
                {
                    // const context: an object literal member keeps this literal type (`{ kind: 'a' as const }`)
                    (left as { asConst?: boolean }).asConst = true;
                    return left;
                }
                // `x as never` only silences the type checker: the value stays what it is (retyped, it would be no value at all)
                if ((right as any)?.kind === 'primitive' && (right as any)?.name === 'never')
                    return left;
                // A literal is simply retyped; a runtime value needs a real conversion at emit time.
                const numericTarget = (right as any)?.kind === 'native' || ((right as any)?.kind === 'primitive' && (right as any)?.name === 'number');
                // ... and so does a cast to a collection: a plain object type holds it in its wrapper (`Value.toPlainObject`)
                if (!numericTarget && !namesCollection(right) || (left as ExpressionLite).type === ExpressionType.ConstantExpression)
                {
                    // the cast leaves the tree: a tree walked again (a clone of a template) reads its type from here
                    (left as { castType?: unknown }).castType = right;
                    context.setType(left, right as unknown as Type<any>);
                    markHeldStructurally(left as ExpressionLite, right as unknown as Type<any>, context as never);
                    return left;
                }
                const cast = Object.assign(new AsExpression(left as ExpressionLite, right), { loc: (left as any).loc });
                context.setType(cast as any, right as unknown as Type<any>);
                return cast as any;
            },
            parameters: [
                {
                    name: 'operand',
                    type: {
                        kind: 'typeRef',
                        name: 'TIn',
                    },
                    optional: false,
                    rest: false,
                },
                {
                    name: 'type',
                    type: {
                        kind: 'typeRef',
                        name: 'TOut'
                    },
                    optional: false,
                    rest: false,
                    parsingMode: 'type',
                    tokenType: 'type',
                }
            ],
            returnType: {
                kind: 'typeRef',
                name: 'TOut',
            }
        }, {
            operator: 'is',
            tokenType: 'keyword',
            type: 'infix',
            associativity: 'left',
            parsingModes: ['type'],
            precedence: 5,
            kind: 'function',
            associative: false,
            commutative: false,
            distributive: false,
            typeParams: [
                { kind: 'typeParam', name: 'TIn' },
                { kind: 'typeParam', name: 'TOut' }
            ],
            parameters: [
                {
                    name: 'operand',
                    type: {
                        kind: 'typeRef',
                        name: 'TIn',
                    },
                    parsingMode: 'expressions'
                },
                {
                    name: 'type',
                    type: {
                        kind: 'typeRef',
                        name: 'TOut'
                    },
                    parsingMode: 'type',
                }
            ],
            returnType: booleanType,
            narrow(leftType, rightType, leftKey, rightKey)
            {
                // (a call of a function returning `x is T` asks this for its argument: true, it is a `T`; false, it is what it was)
                return rightType && leftKey ? {
                    kind: 'narrow', of: leftType, facts: [{
                        key: leftKey,
                        whenTrue: rightType,
                        whenFalse: leftType ?? unknownType
                    }]
                } : undefinedType;
            }
        }, {
            operator: 'instanceof',
            emit: emitInstanceofOperator,
            tokenType: 'keyword',
            type: 'infix',
            associativity: 'left',
            parsingModes: ['expressions'],
            precedence: 50,
            kind: 'function',
            associative: false,
            commutative: false,
            distributive: false,
            typeParams: [
                { kind: 'typeParam', name: 'TIn' },
                { kind: 'typeParam', name: 'TOut' }
            ],
            parameters: [
                {
                    name: 'operand',
                    type: {
                        kind: 'typeRef',
                        name: 'TIn',
                    },
                },
                {
                    name: 'type',
                    type: {
                        kind: 'typeRef',
                        name: 'TOut'
                    },
                    parsingMode: 'type',
                }
            ],
            returnType: booleanType,
            narrow(leftType, rightType, leftKey, rightKey)
            {
                return rightType && leftKey ? {
                    kind: 'narrow', of: leftType, facts: [{
                        key: leftKey,
                        whenTrue: rightType,
                        whenFalse: leftType
                    }]
                } : undefinedType;
            }
        }, {
            operator: 'satisfies',
            tokenType: 'keyword',
            type: 'infix',
            associativity: 'left',
            parsingModes: ['expressions'],
            precedence: 50,
            kind: 'function',
            associative: false,
            commutative: false,
            distributive: false,
            typeParams: [
                { kind: 'typeParam', name: 'TIn' },
                { kind: 'typeParam', name: 'TOut' },
            ],
            replace(context, operand, type)
            {
                context.setType(operand, type as unknown as Type<any>);
                return operand;
            },
            parameters: [
                {
                    name: 'operand',
                    type: {
                        kind: 'typeRef',
                        name: 'TIn',
                    },
                    optional: false,
                    rest: false,
                },
                {
                    name: 'type',
                    type: {
                        kind: 'typeRef',
                        name: 'TOut'
                    },
                    optional: false,
                    rest: false,
                    parsingMode: 'type',
                }
            ],
            returnType: {
                kind: 'typeRef',
                name: 'TOut',
            }
        }, {
            operator: 'infer',
            tokenType: 'keyword',
            type: 'prefix',
            associativity: 'right',
            parsingModes: ['type'],
            precedence: 5,
            kind: 'function',
            typeParams: [
                { kind: 'typeParam', name: 'TOut' },
            ],
            parse(_context, typeRef)
            {
                if (typeRef.kind !== 'typeRef' || !typeRef.name)
                    throw new Error('Invalid infer parsing');
                return { kind: 'infer', name: typeRef.name };
            },
            parameters: [
                {
                    name: 'operand',
                    type: {
                        kind: 'typeRef',
                        name: 'TOut',
                    },
                    tokenType: 'typeParameter'
                },
            ],
            returnType: {
                kind: 'infer',
                name: 'TOut',
            }
        } as Operator<any, MaybeLocated & Type<any>>,
            {
                operator: '??',
                tokenType: 'operator',
                type: 'infix',
                associativity: 'left',
                parsingModes: ['expressions'],
                precedence: 5,
                assignable: true,
                shortCircuit: 'whenNullish',
                associative: false,
                commutative: false,
                distributive: false,
                kind: 'function',
                typeParams: [
                    { kind: 'typeParam', name: 'T1' },
                    { kind: 'typeParam', name: 'T2' }
                ],
                parameters: [{
                    name: 'left',
                    type: { kind: 'typeRef', name: 'T1' },
                    optional: false,
                    rest: false
                }, {
                    name: 'right',
                    type: { kind: 'typeRef', name: 'T2' },
                    optional: false,
                    rest: false
                }],
                returnType: {
                    kind: 'typeRef',
                    base: BuiltInTypes.Exclude,
                    typeArgs: [
                        { kind: 'typeRef', name: 'T1' },
                        { kind: 'union', members: [nullType, undefinedType] },
                    ]
                },
                replace(context, left: Located & ExpressionLite, right: Located & ExpressionLite): Located & ExpressionLite
                {
                    // a left operand that can never hold a value (`never` / `undefined`, as `output` of a context that has none) always falls through to the right one
                    const leftType = (context as { getType?: (node: ExpressionLite) => Type<any> | undefined }).getType?.(left);
                    if (leftType?.kind === 'primitive' && (leftType.name === 'never' || leftType.name === 'undefined' || leftType.name === 'null'))
                        return right;
                    // `map?.values() ?? []`: TypeScript allows of the result what an iterator and an array share, so it is walked as an array
                    const literal = right as { type?: unknown; newType?: string; init?: unknown[] };
                    let walked: Type<any> | undefined;
                    // what is tested for absence is the collection itself: `__iterator()` is called only on one that is there
                    const tested = left;
                    if (literal.type === ExpressionType.NewExpression && literal.newType === '[' && literal.init?.length === 0)
                    {
                        const asArray = collectionAsArray(left, leftType, context as never) as typeof left | undefined;
                        if (asArray)
                        {
                            left = asArray;
                            walked = (context as unknown as { getType(node: ExpressionLite): Type<any> | undefined }).getType(asArray);
                        }
                    }
                    const coalesced = {
                        type: ExpressionType.TernaryExpression,
                        operator: '?:',
                        first: tested,
                        second: left,
                        third: right,
                        loc: { start: left.loc.start, end: right.loc.end }
                    } as Located & TernaryExpression<Located & ExpressionLite>;
                    // `Exclude<any, null | undefined>` would read as `never`: what an `any` holds minus nothing is still `any`
                    const typedContext = context as unknown as { setType(node: unknown, type: Type<any>): void };
                    const isAny = (type: Type<any> | undefined): boolean => type?.kind === 'primitive' && (type.name === 'any' || type.name === 'unknown') || type?.kind === 'union' && type.members.some(isAny);
                    const isAbsent = (type: Type<any>): boolean => type.kind === 'primitive' && (type.name === 'undefined' || type.name === 'null');
                    const fallback = widen((context as { getType?: (node: ExpressionLite) => Type<any> | undefined }).getType?.(right));
                    // `a ?? b` with a `b` that may be absent too: a number or a boolean can only say so if the type does
                    const absentNumber = !!leftType && leftType.kind === 'union' && !!fallback && (isAbsent(fallback) || fallback.kind === 'union' && fallback.members.some(isAbsent))
                        && leftType.members.some(member => member.kind === 'primitive' && (member.name === 'number' || member.name === 'boolean'));
                    if (walked)
                        typedContext.setType(coalesced, walked);
                    else if (isAny(leftType))
                        typedContext.setType(coalesced, anyType);
                    else if (absentNumber)
                        typedContext.setType(coalesced, unionOf([...(leftType as UnionType<any>).members.filter(member => !isAbsent(member)), fallback!]));
                    else if (leftType && (leftType.kind === 'typeParam' || leftType.kind === 'union' && leftType.members.some(member => member.kind === 'typeParam' || member.kind === 'typeRef' && !member.base && isTypeParamName(member.name))))
                    {
                        // `a ?? b` is `a` without its absent members, or `b`
                        const rightType = widen((context as { getType?: (node: ExpressionLite) => Type<any> | undefined }).getType?.(right));
                        const present = leftType.kind === 'union'
                            ? unionOf(leftType.members.filter(member => !(member.kind === 'primitive' && (member.name === 'undefined' || member.name === 'null'))))
                            : leftType;
                        if (rightType && present.kind !== 'typeParam' && present.kind !== 'conditional')
                            typedContext.setType(coalesced, typesEqual(present, rightType) || isAssignableTo(rightType, present) || (right as { type?: string; newType?: string; init?: unknown[] }).type === 'new' && (right as { newType?: string }).newType === '[' && !(right as { init?: unknown[] }).init?.length ? present : unionOf([present, rightType]));
                    }
                    return coalesced;
                }
            },
            {
                operator: 'as',
                tokenType: 'keyword',
                type: 'infix',
                associativity: 'left',
                parsingModes: ['expressions'],
                precedence: 50,
                kind: 'function',
                associative: false,
                commutative: false,
                distributive: false,
                typeParams: [
                    { kind: 'typeParam', name: 'TIn' },
                ],
                parameters: [
                    {
                        name: 'operand',
                        type: {
                            kind: 'typeRef',
                            name: 'TIn',
                        },
                        optional: false,
                        rest: false,
                    },
                    {
                        name: 'type',
                        type: MandatoryType,
                        parsingMode: 'type',
                        tokenType: 'type',
                        optional: false,
                        rest: false
                    }
                ],
                // `x!` only: `any` (`x as any`) would match the marker too
                acceptsArguments: types => (types[1] as { name?: string } | undefined)?.name === MandatoryType.name,
                replace(context, left)
                {
                    const type = context.getType(left)!;
                    (left as { assertedPresent?: boolean }).assertedPresent = true;

                    if (type)
                    {
                        switch (type.kind)
                        {
                            case 'union': {
                                const newType = {
                                    kind: 'union',
                                    members: type.members.filter(t => !typesEqual(t, undefinedType) && !typesEqual(t, nullType))
                                } satisfies UnionType<any>;
                                if (newType.members.length === 1)
                                    context.setType(left, newType.members[0]!);
                                else
                                    context.setType(left, newType);

                                break;
                            }
                            default:
                                break;
                            // debugger;
                        }
                    }
                    return left;
                },
                returnType: {
                    kind: 'conditional',
                    checkType: { kind: 'typeRef', name: 'TIn' },
                    extendsType: undefinedType,
                    trueType: neverType,
                    falseType: { kind: 'typeRef', name: 'TIn' }
                }
            },
            {
                operator: 'in',
                emit: emitInOperator,
                tokenType: 'keyword',
                type: 'infix',
                associativity: 'left',
                parsingModes: ['expressions', 'type'],
                precedence: 50,
                kind: 'function',
                associative: false,
                commutative: false,
                distributive: false,
                typeParams: [
                    { kind: 'typeParam', name: 'TProp', constraint: { kind: 'union', members: [stringType, numberType] } },
                    { kind: 'typeParam', name: 'TIn' },
                ],
                narrow(leftType, rightType, leftKey, rightKey)
                {
                    if (leftType.kind === 'literal')
                    {
                        return {
                            kind: 'intersection', members: [
                                rightType!,
                                {
                                    kind: 'object',
                                    callSignatures: [],
                                    properties: new Map([[leftType.value as string | number, { type: unknownType, optional: false, readonly: false }]])
                                }]
                        } satisfies Type<any>
                    }
                    // `key in obj` with a key only known at run time says nothing about the type
                    return undefined;
                },
                parameters: [
                    {
                        name: 'operand',
                        type: {
                            kind: 'typeRef',
                            name: 'TProp',
                        },
                        optional: false,
                        rest: false,
                    },
                    {
                        name: 'type',
                        type: { kind: 'typeRef', name: 'TIn' },
                        optional: false,
                        rest: false
                    }
                ],
                returnType: booleanType
            },
            intersectionOperator,
            unionOperator,
            prefixUnionOperator,
            {
                operator: '?.',
                tokenType: 'operator',
                kind: 'function',
                type: 'infix',
                parameters: [{ name: 'source', type: { kind: 'typeRef', name: 'TSource' } }, { name: 'source', type: { kind: 'typeRef', name: 'TSource' } }],
                parsingModes: ['expressions'],
                parse(_context, left, right)
                {
                    // `a?.name`: the name is a constant, like after a plain `.`
                    const name = right as unknown as { type?: string; name?: string };
                    // `a?.[i]`: the bracket is an index, not an array literal
                    const bracket = right as unknown as { type?: string; newType?: string; init?: { source: unknown }[] };
                    const member = bracket.type === 'new' && bracket.newType === '[' && bracket.init?.length === 1
                        ? bracket.init[0]!.source
                        : name.type === 'param' && typeof name.name === 'string' ? Object.assign(new ConstantExpression(name.name), { loc: (right as any).loc }) : right;
                    return new MemberExpression(left as any, member as any, true) as any;
                },
                precedence: 100,
                associativity: 'left',
                returnType: unknownType,
                narrow(left, right, leftKey, rightKey)
                {
                    if (right !== unknownType)
                        return right;
                    // nothing is known about the members of an `any`
                    if (left.kind === 'primitive' && (left.name === 'any' || left.name === 'unknown'))
                        return anyType;
                    if (left.kind === 'class')
                    {
                        left = left.instanceType;
                    }
                    if (left.kind === 'object')
                    {
                        const knownProperties = left.properties as Map<string | number | Symbol, { type: Type<any> }>;
                        if (knownProperties.has(rightKey!))
                        {
                            return knownProperties.get(rightKey!)!.type;
                        }
                    }
                    return neverType;

                }
            },
        ),
        // (no call spread in the natively compiled dialect: the narrowing operators are their own plugin, in the same position)
        operatorPluginOf(narrowingOperators),
        operatorPlugin(
            callOperator,
            optionalCallOperator,
            genericCallOperator,
            instantiationOperator,
            ternaryConditionOperator,
            {
                // `typeof x` in code: the name of the static type (values are statically typed, there are no run-time tags)
                kind: 'function',
                tokenType: 'keyword',
                operator: 'typeof',
                type: 'prefix',
                associativity: 'right',
                parsingModes: ['expressions'],
                precedence: 90,
                parameters: [{ name: 'operand', type: anyType, parsingMode: 'expressions' }],
                returnType: stringType,
                emit(context: unknown, value: unknown, operand: unknown)
                {
                    return emitTypeofName(context as LLVMCodeGenContext, value as LLVMIRValue, operand);
                },
            },
            {
                // `delete o.x;` / `delete o[k];` (statement). Emitted by the unary emit plugin, which must not read the operand first
                // (reading it would run a `__get` hook), so `emit` here only marks the operator as emittable.
                kind: 'function',
                tokenType: 'keyword',
                operator: 'delete',
                type: 'prefix',
                associativity: 'right',
                parsingModes: ['statements'],
                precedence: 90,
                parameters: [{ name: 'operand', type: anyType, parsingMode: 'expressions' }],
                returnType: booleanType,
                emit()
                {
                    return { error: "'delete' is only supported on a property of a plain object" } as unknown as LLVMIRValue;
                },
            },
            {
                kind: 'function',
                tokenType: 'keyword',
                operator: 'throw',
                type: 'prefix',
                associativity: 'right',
                parsingModes: ['statements'],
                precedence: 100,
                parameters: [{ name: 'error', type: anyType, parsingMode: 'expressions' }],
                returnType: voidType,
                // `throw value`: store it and jump to the innermost `try` (see llvm/plugins/statements/try-emit.ts)
                emit(context: unknown, value: unknown)
                {
                    emitThrow(context as LLVMCodeGenContext, value as LLVMIRValue);
                    return { kind: 'const-int', value: 0, type: { kind: 'i32' } } as LLVMIRValue;
                },
            },
            {
                kind: 'function',
                tokenType: 'operator',
                operator: '=>',
                type: 'infix',
                associativity: 'left',
                parsingModes: ['expressions'],
                precedence: 2,
                parameters: [
                    { name: 'params', type: anyType, parsingMode: 'expressions' },
                    { name: 'body', type: anyType, parsingMode: 'statements' }
                ],
                parse(_context, param, body)
                {
                    const paramName = narrowKeyOf(param as any)

                    if (!paramName)
                        throw new Error('No param name could be inferred');

                    return {
                        type: 'function-declaration',
                        name: 'anonymous<' + crypto.randomUUID() + '>',
                        parameters: [{ name: paramName, mutable: true, declaredType: unknownType, type: 'parameter-declaration' }],
                        returnType: unknownType,
                        body: body as unknown as Located & BlockStatement,
                        exported: false,
                        generic: undefined,
                        loc: { start: param.loc?.start, end: body.loc?.end }
                    } as FunctionDeclaration<any> as any;
                },
                returnType: voidType,
            },
            {
                kind: 'function',
                operator: 'extends,?,:',
                tokenType: ['keyword', 'operator', 'operator'],
                parsingModes: ['type'],
                type: 'delimited',
                precedence: 50,
                parameters: [{ name: 'left', type: anyType },
                { name: 'condition', type: anyType },
                { name: 'trueCase', type: anyType },
                { name: 'falseCase', type: anyType },
                ],
                returnType: anyType,
                parse(_context, left, condition, trueCase, falseCase)
                {
                    return {
                        kind: 'conditional',
                        checkType: left,
                        extendsType: condition,
                        trueType: trueCase,
                        falseType: falseCase
                    } as Type<any>
                }
            } as DelimitedOperator<any, MaybeLocated & Type<any>>,
        ),
        // new AsOperatorPlugin(),
        // new SatisfiesOperatorPlugin(),
        new NonNullAssertionPlugin(),
        // Bitwise operators
        // new BitwiseAndOperatorPlugin(),
        // new BitwiseOrOperatorPlugin(),
        // new BitwiseXorOperatorPlugin(),
        // new BitwiseNotOperatorPlugin(),
        // // Increment/Decrement
        // new PreIncrementOperatorPlugin(),
        // new PostIncrementOperatorPlugin(),
        // new PreDecrementOperatorPlugin(),
        // new PostDecrementOperatorPlugin(),
        // ECMAScript operators
        new TypeofOperatorPlugin(),
        // `void x` is a prefix operator declared as data (ecmascript-base/boolean.ts)
        // new OptionalChainingPlugin(),
        // // new MandatoryChainingPlugin(),
        // // new MandatoryPlugin(),
        // new InstanceofOperatorPlugin(),
        // TypeScript statements
        new ClassDeclarationPlugin(),
        new ClassIndexSignaturePlugin(),
        new ClassExpressionPlugin(),
        new ClassPropertyPlugin(),
        new ClassMethodPlugin(),
        new ClassAccessorPlugin(),
        new InterfaceDeclarationPlugin(),
        new TypeAliasDeclarationPlugin(),
        new EnumDeclarationPlugin(),
        new ImportDeclarationPlugin(),
        new ExportDeclarationPlugin(),
        new SingleLineComment(),
        new MultiLineComment(),
        new TypeNamePlugin(),
        new TypeGenericPlugin() as any,
        // new TypeUnionPlugin(),
        // new TypeIntersectionPlugin(),
        new TypeParenthesisPlugin(),
        new TypeNewObjectPlugin(),
        new AnonymousConstructorTypePlugin(),
        new LambdaTypePlugin(),

        new TypeDefinitionGenericPlugin(),
        new TypeDefinitionNamePlugin(),
        new TypeDefinitionNewObjectPlugin(),
        new ArrayTypeDefinitionPlugin(),

        new ArrayTypePlugin<any>(),
        new NewArrayPlugin(),
        new NewObjectPlugin(),

        new CallWalkerPlugin(),
        new MemberWalkerPlugin(),
        new AsOperatorWalkerPlugin(),
        new AsExpressionWalkerPlugin(),
        new TernaryWalkerPlugin(),

        new TypeAliasDeclarationWalkerPlugin(),
        new EnumDeclarationWalkerPlugin(),
        new ImportDeclarationWalkerPlugin(),
        new ExportDeclarationWalkerPlugin(),
        // new TypeExpressionWalkerPlugin(TypeKind.Function),
        // new TypeExpressionWalkerPlugin(TypeKind.Generic),
        // new TypeExpressionWalkerPlugin(TypeKind.Pointer),
        // new TypeExpressionWalkerPlugin(TypeKind.Primitive),
        // new TypeExpressionWalkerPlugin(TypeKind.Reference),
        // new TypeExpressionWalkerPlugin(TypeKind.Struct),
        // new TypeExpressionWalkerPlugin(TypeKind.Void),
        // new UnionTypeExpressionWalkerPlugin(),
        // new ArrayTypeExpressionWalkerPlugin(),
        new InstantiateExpressionWalkerPlugin(),
        new NewExpressionWalkerPlugin(),
        // new CoalescingEmitPlugin(),

        new TypeInferenceAnalyzer(),
    ]
};

// a class expression is declared just before its statement: see class-expression.ts
ModuleScheduler.registerParsedHook((modulePath, program) => liftClassExpressions(program));
// a class declared in a function that uses nothing of it is declared at module level: see local-classes.ts
ModuleScheduler.registerParsedHook((modulePath, program) => { liftLocalClasses(program, modulePath); });
