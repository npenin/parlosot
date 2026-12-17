import { nextInModule } from '../../../pipeline/module-counters.js';
/**
 * Function Declaration Plugin
 * Parses: fn name(params) -> Type { ... }
 */


import { asExpression, asFailure, ParseContext, type Parser, type StringCursor } from '../../../parser/parser.js';
import type { NoPhaseSupport, PipelineContext, PipelineRunResult } from '../../../pipeline/types.js';
import { Token } from '../../../parser/helpers/token.js';
import type { ExpressionLite } from '../../../parser/expressions/expression.js';
import type { BlockStatement, ClassDeclaration, ExpressionStatement, FunctionDeclaration, IfStatement, ParameterDeclaration, VariableDeclaration, Statement, VariableDeclarationTarget } from '../../../parser/statements/index.js';
import { expandDestructuring } from '../../../parser/helpers/destructuring.js';
import type { Located, MaybeLocated } from '../../../shared/extensions.js';
import type { BinaryExpression } from '../../../parser/expressions/binary-expression.js';
import { ExpressionType, ParameterExpression } from '../../../parser/expressions/index.js';
import { BuiltInTypes, unknownType, type Type, type TypeParam } from '../../semantic/plugins/type-inference/_types.js';
import type { AssignmentExpression } from '../../../parser/expressions/assignment-expression.js';
import type { ParserWalkerPlugin } from '../../../shared/parser-plugin.js';
import { parseModifiers, type Modifiers } from './class-member-utils.js';
import { parseInModifierScope } from '../../../shared/modifier-scope.js';
import { augmentResults } from '../../../pipeline/index.js';
import { BraceBlockStatementPlugin } from './block-statement.js';
import { TypeDefinitionGenericPlugin } from '../../../parser/plugins/type-definition/generic-plugin.js';
import { VariableDeclarationPlugin } from './variable-declaration.js';
import { parseBorrowPrefix, type BorrowSyntax } from '../../../shared/borrow-syntax.js';

const token = new Token('function');
const async = new Token('async');

export type FunctionSignatureParseResult<TNative> = PipelineRunResult<{ typeParams: TypeParam<TNative>[] | undefined, parameters: ParameterDeclaration<TNative>[]; returnType: Type<TNative> | undefined; returnBorrow?: BorrowSyntax | undefined }>;

export class FunctionDeclarationPlugin<TNative> implements ParserWalkerPlugin<Located & FunctionDeclaration<TNative>, TNative>
{

    initializeParser(parser: Parser<TNative>): void
    {
        token.registerKeyword(parser);
        parser.registerScopedModifier({ modifier: 'Async', token: async }, 'function');
        // `native function` is a C function: exact name, C ABI; without a body it is defined by C or Rust
        parser.registerScopedModifier({ modifier: 'Native', token: new Token('native') }, 'function');
        parser.nonReservedKeywords.add('native');
        // `inline function`: a pure function the LLVM backend inlines where it is called (inline-check.ts); `inline` stays an identifier elsewhere
        parser.registerScopedModifier({ modifier: 'Inline', token: new Token('inline') }, 'function');
        parser.nonReservedKeywords.add('inline');
    }

    can_parse(source: StringCursor, context: ParseContext, parser: Parser<TNative>, previous?: ExpressionLite): boolean
    {
        if (context.currentMode !== 'expressions' && context.currentMode !== 'exports')
            return false;

        const view = source.freeze();
        parseModifiers(view, context, { customModifiers: parser.modifiersByScope.get('function') })

        view.skipWhitespaceAndComments(context.tokens);
        // `function f()`, `function* g()`, and the anonymous `function()` / `function(a)`
        return !!token.parse(view, /\s|\*|\(/);
    }

    parse(source: StringCursor, context: ParseContext, parser: Parser<TNative>)
    {
        const start = source.getPosition();

        const modifiers = parseModifiers(source, context, { customModifiers: parser.modifiersByScope.get('function') })
        source.skipWhitespaceAndComments(context.tokens);


        token.parse(source);
        context.tokens.push({ start: start.offset, end: source.offset, type: 'keyword' })

        source.skipWhitespaceAndComments(context.tokens);
        const isGenerator = source.read('*');
        source.skipWhitespaceAndComments(context.tokens);

        // Name
        const nameStart = source.offset;
        const name = parser.readIdentifier(source) ?? `anonymous<${crypto.randomUUID()}>`;
        context.tokens.push({ start: nameStart, end: source.offset, type: 'function', modifiers: ['declaration', ...Object.keys(modifiers).filter(k => k !== 'visibility')] })

        context.enterMode('type-definition')
        const gen = parser.parsePostFix<MaybeLocated & Type<TNative>>(source, context, 1, { kind: 'typeRef', name: name });
        context.exitMode('type-definition');


        source.skipWhitespaceAndComments(context.tokens);

        const signatureResult = parseInModifierScope(parser, modifiers, () => FunctionDeclarationPlugin.parseFunctionSignature<TNative>(source, context, parser, { parseReturnType: false }));
        if (!signatureResult.success)
            return asFailure(signatureResult);
        const parameters = signatureResult.output!.parameters;
        const declaredThis = signatureResult.output!.declaredThis;

        source.skipWhitespaceAndComments(context.tokens);

        // Optional return type
        let returnType: Type<TNative> | undefined;
        let returnBorrow: BorrowSyntax | undefined;
        if (source.read(':'))
        {
            source.skipWhitespaceAndComments(context.tokens);
            returnBorrow = parseInModifierScope(parser, modifiers, () => parseBorrowPrefix(source, context, parser));

            const returnTypeResult = parser.parseType(source, context, 1);
            if (!returnTypeResult.success || !returnTypeResult.output)
                return asFailure<FunctionDeclaration<TNative>>(returnTypeResult);
            returnType = returnTypeResult.output;

            source.skipWhitespaceAndComments(context.tokens);
        }

        // `native function f(): T;`: no body, only a declaration of a function defined outside
        const external = !!modifiers.isNative && source.char !== '{';
        let body: Located & BlockStatement;
        if (external)
        {
            source.read(';');
            const here = source.getPosition();
            body = { statementKind: 'block', statements: [], loc: { start: here, end: here } } as Located & BlockStatement;
        }
        else
        {
            // Body
            context.enterMode('statements')
            // the registered block plugin, found by `instanceof` (a class is not a value in the dialect)
            let blockPlugin: object | undefined;
            const registeredPlugins = parser.pluginList();
            for (let pluginIndex = 0; pluginIndex < registeredPlugins.length; pluginIndex++)
                if (registeredPlugins[pluginIndex] instanceof BraceBlockStatementPlugin)
                {
                    blockPlugin = registeredPlugins[pluginIndex];
                    break;
                }
            if (!blockPlugin)
                return context.reportUnrecoverableError(`Parser plugin 'BraceBlockStatementPlugin' is not registered`, source.getPosition()) as never;
            const bodyResult = parseInModifierScope(parser, modifiers, () => parser.parseInstance(blockPlugin as never, source, context));
            context.exitMode('statements')
            if (!bodyResult.success || !bodyResult.output)
                return asFailure<FunctionDeclaration<TNative>>(bodyResult);

            body = bodyResult.output as Located & BlockStatement;

            if (body.statementKind !== 'block')
                body = {
                    statementKind: 'block',
                    statements: [body],
                    loc: { start: body.loc.start, end: body.loc.end }
                } as Located & BlockStatement;
        }

        prependDefaultParameterInit(parameters, body, start);

        // `...args` of a function defined outside is the C `...`, not an array: the shape `std:libc` uses for `printf`
        const last = parameters.at(-1);
        if (external && last?.rest)
            parameters[parameters.length - 1] = { ...last, name: '...', rest: false, declaredType: { kind: 'native', native: { kind: 'vararg' } } as unknown as Type<TNative> };

        const statement: Located & FunctionDeclaration<TNative> = {
            type: 'function-declaration',
            name: name,
            parameters,
            isAsync: modifiers.isAsync ?? false,
            ...(isGenerator ? { isGenerator: true } : {}),
            isOwned: modifiers.isOwned ?? false,
            ...(modifiers.isNative ? { isNative: true } : {}),
            ...(modifiers.isInline ? { isInline: true } : {}),
            ...(external ? { isExternalDeclaration: true } : {}),
            returnType: returnType,
            ...(returnBorrow ? { returnBorrow } : {}),
            // `function f(this: T)`: the type of `this`, not a parameter
            ...(declaredThis ? { declaredThis } : {}),
            body: body as Located & BlockStatement,
            exported: false,
            generic: gen?.output?.kind === 'generic' ? gen?.output?.typeParams : undefined,
            loc: { start, end: body.loc.end }
        };

        if (context.currentMode === 'statements')
            return context.pass({
                statementKind: 'expression',
                expression: statement,
                loc: statement.loc,
            } as ExpressionStatement);

        return context.pass(statement);
    }
    public static parseFunctionSignature<TNative>(
        source: StringCursor,
        context: ParseContext,
        parser: Parser<TNative>,
        options?: { name?: string | undefined, allowReadonly?: boolean; allowMemberVisibility?: boolean; parent?: ClassDeclaration<TNative>; parseReturnType?: boolean }
    ): PipelineRunResult<{ typeParams: TypeParam<TNative>[] | undefined, parameters: ParameterDeclaration<TNative>[]; returnType: Type<TNative> | undefined; returnBorrow?: BorrowSyntax | undefined; declaredThis?: Type<TNative> | undefined }>
    {
        let gen: PipelineRunResult<MaybeLocated & Type<TNative>> | undefined;
        if (options?.name)
        {
            context.enterMode('type-definition')
            try
            {
                let genPlugin: object | undefined;
                const registeredPlugins = parser.pluginList();
                for (let pluginIndex = 0; pluginIndex < registeredPlugins.length; pluginIndex++)
                    if (registeredPlugins[pluginIndex] instanceof TypeDefinitionGenericPlugin)
                    {
                        genPlugin = registeredPlugins[pluginIndex];
                        break;
                    }
                if (!genPlugin)
                    return context.reportUnrecoverableError(`Parser plugin 'TypeDefinitionGenericPlugin' is not registered`, source.getPosition()) as never;
                const hasGen = parser.canParseInstance<MaybeLocated & Type<TNative>>(genPlugin as any, source, context, 1, { kind: 'typeRef', name: options.name });

                augmentResults(context, hasGen);
                if (!hasGen.canContinue)
                    return context;
                if (hasGen.output)
                {
                    gen = parser.parseInstance(hasGen.output!, source, context, 1, { kind: 'typeRef', name: options.name });
                    augmentResults(context, gen);
                    if (!gen.canContinue)
                        return context;
                }
            }
            finally
            {
                context.exitMode('type-definition');
            }

        }

        if (!source.read('('))
        {
            return context.reportUnrecoverableError(`Expected '('`, source.getPosition());
        }

        const parameters: ParameterDeclaration<TNative>[] = [];
        source.skipWhitespaceAndComments(context.tokens);

        if (!source.read(')'))
        {
            context.enterMode('parameter')
            try
            {
                while (true)
                {
                    const paramStart = source.getPosition();
                    // const mutable = source.read('mut ');
                    // if (mutable) source.skipWhitespaceAndComments(context.tokens);

                    let memberVisibility: Modifiers | undefined;
                    if (options?.allowMemberVisibility)
                    {
                        memberVisibility = parseModifiers(source, context, { visibility: true });
                        source.skipWhitespaceAndComments(context.tokens);
                    }

                    if (options?.allowReadonly && source.read('readonly'))
                    {
                        context.tokens.push({ start: source.offset - 'readonly'.length, end: source.offset, type: 'keyword' });
                        if (!memberVisibility)
                            memberVisibility = { visibility: 'private', isStatic: false, isReadonly: true, isAbstract: false, isAsync: false };
                        else
                            memberVisibility.isReadonly = true;
                        source.skipWhitespaceAndComments(context.tokens);
                    }

                    // Check for rest parameter marker (...)
                    let rest = source.read('...');
                    if (rest) source.skipWhitespaceAndComments(context.tokens);

                    let decl: PipelineRunResult<{ optional: boolean, name: VariableDeclarationTarget<TNative>, declaredType: Type<TNative> | undefined, initializer: ExpressionLite | undefined, borrow?: 'shared' | 'exclusive' | undefined }>;

                    decl = VariableDeclarationPlugin.parse(source, context, parser, memberVisibility!);

                    if (!decl.success)
                        return asFailure(decl);

                    if (!decl.output)
                        return context.reportUnrecoverableError('No declaration could be parsed');

                    // (a constructor parameter declares a property only with a modifier: `constructor([a, b])` does not)
                    if (memberVisibility && (memberVisibility.visibility || memberVisibility.isReadonly))
                        if (typeof decl.output.name !== 'string')
                            return context.reportRecoverableError('A class property cannot be a destructured property');
                        else
                            options?.parent?.properties.push({
                                statementKind: 'class-property',
                                name: decl.output!.name,
                                type: decl.output.declaredType ?? unknownType,
                                visibility: memberVisibility.visibility ?? 'public',
                                static: memberVisibility.isStatic ?? false,
                                readonly: memberVisibility.isReadonly ?? false,
                                optional: decl.output.optional,
                                initializer: decl.output.initializer,
                                loc: { start: paramStart, end: source.getPosition() }
                            });

                    parameters.push({
                        name: decl.output.name,
                        type: 'parameter-declaration',
                        declaredType: decl?.output.declaredType,
                        ...(decl.output.borrow ? { borrow: decl.output.borrow } : {}),
                        mutable: !memberVisibility?.isReadonly,
                        optional: decl.output.optional,
                        exported: false,
                        rest,
                        // `constructor(public readonly x: T)`: this parameter also declares a property
                        ...(memberVisibility && (memberVisibility.visibility || memberVisibility.isReadonly) ? { propertyModifiers: memberVisibility } : {}),
                        initializer: decl.output.initializer,
                        loc: { start: paramStart, end: source.getPosition() }
                    });

                    source.skipWhitespaceAndComments(context.tokens);
                    if (source.read(','))
                    {
                        source.skipWhitespaceAndComments(context.tokens);
                        if (source.read(')'))
                            break;
                        continue;
                    }

                    if (source.read(')'))
                        break;

                    return context.reportRecoverableError(`Expected ')' or ',' after parameter`, source.getPosition());
                }
            }
            finally
            {
                context.exitMode('parameter')
            }
        }

        source.skipWhitespaceAndComments(context.tokens);

        // TypeScript's `this: T` declares the type of `this`: it is not a parameter, no argument goes to it
        let declaredThis: Type<TNative> | undefined;
        if (parameters[0]?.name === 'this')
            declaredThis = parameters.shift()!.declaredType;

        let returnType: Type<TNative> | undefined;
        let returnBorrow: BorrowSyntax | undefined;
        if (options?.parseReturnType !== false && source.read(':'))
        {
            source.skipWhitespaceAndComments(context.tokens);
            returnBorrow = parseBorrowPrefix(source, context, parser);
            const returnTypeResult = parser.parseType(source, context);
            if (!returnTypeResult.success || !returnTypeResult.output)
                return asFailure(returnTypeResult);
            returnType = returnTypeResult.output;
        }

        source.skipWhitespaceAndComments(context.tokens);
        return context.pass({ typeParams: gen?.output?.kind === 'generic' ? gen.output.typeParams : undefined, parameters, declaredThis, returnType, returnBorrow });
    }

    public static parseParams<TNative>(source: StringCursor, context: ParseContext, parser: Parser<TNative>, parseGeneric?: boolean): PipelineRunResult<ParameterDeclaration<TNative>[]>
    {
        const signature = FunctionDeclarationPlugin.parseFunctionSignature(source, context, parser, { parseReturnType: false, name: parseGeneric ? 'anon' : undefined });
        if (!signature.success)
            return asFailure(signature);
        return context.pass(signature.output!.parameters);
    }

    public can_walk(node: ExpressionLite | Statement): node is Located & FunctionDeclaration<TNative>
    {
        return 'type' in node && node.type === 'function-declaration' && !('visibility' in node);
    }

    public walk(statement: FunctionDeclaration<TNative>, context: PipelineContext<any>, composer: NoPhaseSupport<ExpressionLite | Statement>): PipelineRunResult
    {
        if (statement.body)
            return composer.walk(statement.body, context, composer);
        return context;
    }
}


/** `([a, b]) => ...` / `({ x }) => ...`: the parameter gets a temporary name and the body starts with the destructuring of it */

export function prependParameterDestructuring(parameters: ParameterDeclaration<any>[], body: Located & BlockStatement): void
{
    for (const param of parameters)
    {
        if (typeof param.name === 'string' || !param.name)
            continue;
        const temporary = `$p${nextInModule("destructured-parameter")}`;
        const pattern = param.name;
        (param as { name: unknown }).name = temporary;
        body.statements.unshift(...expandDestructuring({
            statementKind: 'variable-declaration',
            name: pattern,
            mutable: true,
            optional: false,
            exported: false,
            declaredType: undefined,
            initializer: Object.assign(new ParameterExpression(temporary), { loc: param.loc }),
            loc: param.loc,
        } as unknown as Located & VariableDeclaration<any>));
    }
}

/** `function f(a, b = 5)`: the body starts with `if (undefined === b) b = 5;` for each default value */
export function prependDefaultParameterInit(parameters: ParameterDeclaration<any>[], body: Located & BlockStatement, start: any): void
{
    prependParameterDestructuring(parameters, body);
    const defaultParamInit = parameters.filter(p => p.initializer);
    for (const param of defaultParamInit)
    {
        body.statements.unshift({
            statementKind: 'if',
            condition: {
                type: 'binary', operator: '===',
                // `undefined === param`: the declared `===` overload has `undefined` on the left
                left: Object.assign(new ParameterExpression(BuiltInTypes.undefined.name), { loc: param.loc }),
                right: Object.assign(new ParameterExpression(param.name as string), { loc: param.loc }),
                loc: (param.initializer)?.loc,
            } as Located & BinaryExpression<ExpressionLite>,
            thenBranch: {
                statementKind: 'expression', expression: {
                    type: ExpressionType.AssignmentExpression,
                    left: Object.assign(new ParameterExpression(param.name as string), { loc: param.loc }),
                    right: param.initializer,
                    loc: { start: (param.initializer)?.loc?.start ?? param.loc?.start ?? start, end: (param.initializer)?.loc?.end ?? param.loc?.end ?? start }
                } as Located & AssignmentExpression<Located & ExpressionLite>,
                loc: (param.initializer)?.loc
            } as Located & ExpressionStatement,
            loc: (param.initializer)?.loc,
            isParameterInit: true,
        } as Located & IfStatement)
    }
}
