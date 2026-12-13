/**
 * Class declaration plugin.
 * Parses class declarations and delegates member parsing to dedicated plugins via class-members mode.
 */

import type { ParseContext, Parser, StringCursor } from '../../../parser/parser.js';
import { type NoPhaseSupport, type PipelineContext, type PipelineRunResult } from '../../../pipeline/types.js';
import { Token } from '../../../parser/helpers/token.js';
import { initializeClassMemberTokens, parseModifiers, type Modifiers } from './class-member-utils.js';

import type { ParserWalkerPlugin } from '../../../shared/parser-plugin.js';
import type { ExpressionLite } from '../../../parser/expressions/expression.js';
import type { ClassDeclaration, Statement } from '../../../parser/statements/index.js';
import type { ClassProperty, ClassMethod, ClassAccessor } from '../../../parser/statements/class-member-types.js';
import type { Located, MaybeLocated } from '../../../shared/extensions.js';
import type { Type } from '../../semantic/plugins/type-inference/_types.js';
import { augmentResults } from '../../../pipeline/runner.js';
import { CallExpression, ConstantExpression, ExpressionType, ParameterExpression } from '../../../parser/expressions/index.js';
import { BraceBlockStatementPlugin } from './block-statement.js';
import type { BlockStatement } from '../../../parser/statements/index.js';
import { parseInModifierScope } from '../../../shared/modifier-scope.js';


const ClassToken = new Token('class');
// `struct`: a value type, declared like a native class
const StructToken = new Token('struct');
const structDeclarationStart = /struct\s+[A-Za-z_$][A-Za-z0-9_$]*\s*[<{]/;

/** whether `struct Name {` (or `struct Name<`) is next: a declaration, not the name `struct` */
function startsStruct(source: StringCursor): boolean
{
    const view = source.freeze() as StringCursor;
    return !!view.exec(structDeclarationStart);
}

/** names given to anonymous class expressions (`$class0`, …) */
let nextAnonymousClass = 0;
const AbstractToken = new Token('abstract');
const implementsToken = new Token('implements');
const extendsToken = new Token('extends');

export interface GenericExpression<TNative> extends ExpressionLite
{
    type: 'generic',
    typeParams: Type<TNative>[];
    source: ExpressionLite;
}


export class ClassDeclarationPlugin<TNative> implements ParserWalkerPlugin<Located & ClassDeclaration<TNative>, TNative>
{
    can_walk(node: ExpressionLite | Statement): node is Located & ClassDeclaration<TNative>
    {
        return 'statementKind' in node && node.statementKind === 'class-declaration';
    }

    walk(statement: ClassDeclaration<TNative>, context: PipelineContext<any>, composer: NoPhaseSupport<ExpressionLite | Statement>): PipelineRunResult<any>
    {
        for (const member of [statement.constructor, ...statement.properties, ...statement.methods, ...statement.accessors])
        {
            if (member)
                augmentResults(context, composer.walk(member, context, composer));
        }
        return context;
    }

    initializeParser(parser: Parser<TNative>): void
    {
        ClassToken.registerKeyword(parser);
        // (`struct` is not reserved: `struct` followed by a name starts a declaration, elsewhere it is a name like any other)
        StructToken.registerKeyword(parser, true);
        AbstractToken.registerKeyword(parser);
        // ExportToken.registerKeyword(parser);
        initializeClassMemberTokens(parser);
        parser.registerScopedModifier({ modifier: 'Abstract', token: new Token('abstract') }, 'class', 'class-method', 'class-accessor', 'class-property');
        // `native class` = fixed-layout struct class; a plain `class` follows ECMAScript prototype semantics
        parser.registerScopedModifier({ modifier: 'Native', token: new Token('native') }, 'class');
        parser.nonReservedKeywords.add('native');
        parser.registerScopedModifier({ modifier: 'Static', token: new Token('static') }, 'class', 'class-method', 'class-property', 'class-accessor');
        // `override` is a checked hint in TypeScript and changes nothing at run time: members are looked up by name
        parser.registerScopedModifier({ modifier: 'Override', token: new Token('override') }, 'class-method', 'class-property', 'class-accessor');
        parser.nonReservedKeywords.add('override');
    }

    can_parse(source: StringCursor, context: ParseContext, parser: Parser<TNative>, previous?: ExpressionLite): boolean
    {
        if (context.currentMode !== 'statements' && context.currentMode !== 'exports')
            return false;


        if (ClassToken.can_parse(source) || startsStruct(source))
            return true;

        // `abstract` and any extension-registered modifiers must be followed by `class` (or `struct`)
        const view = source.freeze();
        ClassDeclarationPlugin.parseClassModifiers(view, context, parser);
        return ClassToken.can_parse(view) || startsStruct(view);

        // const exportView = ExportToken.peek(source, /\s/);
        // if (!exportView)
        //     return false;

        // return ClassToken.can_parse(exportView);
    }

    /** Consumes `abstract` and extension-registered class modifiers (in any order). */
    private static parseClassModifiers(source: StringCursor, context: ParseContext, parser: Parser<any>): Modifiers
    {
        return parseModifiers(source, context, { visibility: false, customModifiers: parser.modifiersByScope.get('class') })
    }

    parse(source: StringCursor, context: ParseContext, parser: Parser<TNative>, previous?: Statement)
    {
        if (!parser?.readIdentifier)
        source.skipWhitespaceAndComments(context.tokens);

        const start = source.getPosition();
        const exported = context.currentMode === 'exports';

        // const modifiers = parseModifiers(source, { visibility: false });
        const modifiers = ClassDeclarationPlugin.parseClassModifiers(source, context, parser);
        modifiers.visibility = exported ? 'public' : modifiers.visibility;
        // a `'use native';` directive at the top of a file makes every class in it native (for files that must stay valid TypeScript)
        if (!modifiers.isNative && source.nativeDirective)
        {
            modifiers.isNative = true;
            // (told apart from a written `native`: such a file keeps its exported generic classes erased)
            (modifiers as { nativeByDirective?: boolean }).nativeByDirective = true;
        }
        source.skipWhitespaceAndComments(context.tokens);

        const isStruct = StructToken.parse(source);
        if (!isStruct && !ClassToken.parse(source))
        {
            return context.reportRecoverableError(`Expected 'class' keyword`, source.getPosition());
        }
        context.tokens.push({ start: source.offset - (isStruct ? StructToken : ClassToken).value.length, end: source.offset, type: 'keyword' });
        // a struct is a native class held by value
        if (isStruct)
            Object.assign(modifiers, { isNative: true, isValue: true });


        source.skipWhitespaceAndComments(context.tokens);

        // Parse class name
        // a class expression may have no name (`const C = class { .. }`): it gets one of its own
        // (`class extends Base { .. }`: no name, `extends` is not one)
        const name = (/^extends(?![\w$])/.test(source.string.slice(source.offset, source.offset + 8)) ? undefined : parser.readIdentifier(source))
            ?? (context.currentMode === 'expressions' ? `$class${nextAnonymousClass++}` : undefined);
        if (!name)
        {
            return context.reportRecoverableError(`Expected class name`, source.getPosition());
        }
        context.tokens.push({ start: source.offset - name.length, end: source.offset, type: 'class', modifiers: ['declaration'] });

        source.skipWhitespaceAndComments(context.tokens);

        context.enterMode('type-definition')
        const gen = parser.parsePostFix<MaybeLocated & Type<TNative>>(source, context, 1, { kind: 'typeRef', name: name });
        context.exitMode('type-definition');

        const bases: ExpressionLite[] = [];
        if (extendsToken.parse(source))
        {
            context.tokens.push({ start: source.offset - extendsToken.value.length, end: source.offset, type: 'keyword' });

            source.skipWhitespaceAndComments(context.tokens);
            const extendOffset = source.offset;

            const clonedContext = context.clone();
            const base = parser.parseExpression(source, clonedContext, 51);
            // if (!base.success)

            //     return context.reportRecoverableError(`Expected type after 'extends'`, source.getPosition());
            source.skipWhitespaceAndComments(context.tokens);
            let typeName: string | undefined;
            if (!base.success)
            {
                source.offset = extendOffset;
                typeName = parser.readIdentifier(source);
                if (typeName)
                    context.tokens.push({ start: source.offset - typeName!.length, end: source.offset, type: 'type' });
            }
            else
                augmentResults(context, clonedContext);
            if (!base.success && !typeName)
                return context.reportRecoverableError(`Expected type after 'extends'`, source.getPosition());

            if (source.read('<'))
            {
                if (!typeName)
                {
                    if (base.output!.type === ExpressionType.ParameterExpression)
                    {
                        typeName = (base.output as ParameterExpression<TNative>).name;
                        context.tokens.push({ start: source.offset - typeName!.length - 1, end: source.offset, type: 'type' });
                    }

                }
                base.output ??= Object.assign(new ParameterExpression(typeName!), { loc: { start: extendOffset, end: source.getPosition() } });
                const types = [];
                while (true)
                {
                    source.skipWhitespaceAndComments(context.tokens);
                    const type = parser.parseType(source, context, 0);
                    if (!type.success)
                        return type;
                    types.push(type.output);

                    source.skipWhitespaceAndComments(context.tokens);

                    if (source.read('>'))
                        break;

                    if (source.read(','))
                        continue;

                }
                bases.push({
                    type: 'generic',
                    source: base.output!,
                    typeParams: types,
                } as GenericExpression<TNative>)
            }
            else if (!base.success)
                return augmentResults(context, base);
            else
                bases.push(base.output!);
            source.skipWhitespaceAndComments(context.tokens);
        }

        const ifaces: Type<TNative>[] = [];
        if (implementsToken.parse(source))
        {
            context.tokens.push({ start: source.offset - implementsToken.value.length, end: source.offset, type: 'keyword' });

            source.skipWhitespaceAndComments(context.tokens);
            while (true)
            {
                const iface = parser.parseType(source, context, 1);
                if (!iface.success)
                    return context.reportRecoverableError(`Expected type after 'implements'`, source.getPosition());
                ifaces.push(iface.output!);
                source.skipWhitespaceAndComments(context.tokens);
                if (!source.read(','))
                    break;
                source.skipWhitespaceAndComments(context.tokens);
            }
        }

        if (!source.read('{'))
        {
            return context.reportRecoverableError(`Expected '{' after class name`, source.getPosition());
        }

        // Enter class-members mode to parse class members
        context.enterMode('class-members')

        const properties: ClassProperty<Type<TNative>>[] = [];
        const methods: (Located & ClassMethod<TNative>)[] = [];
        const accessors: (Located & ClassAccessor<Type<TNative>>)[] = [];
        let constructor: (Located & ClassMethod<TNative>) | undefined;
        let indexSignature: { keyType: Type<TNative>; valueType: Type<TNative> } | undefined;
        let staticBlocks = 0;

        while (!source.eof && source.char !== '}')
        {
            source.skipWhitespaceAndComments(context.tokens);

            if (source.char === '}') break;
            // `;` alone is an empty class element
            if (source.read(';'))
                continue;

            // `static { .. }`: a static method run once, in order with the static fields (it initializes one)
            const blockStart = source.getPosition();
            if (name && source.exec(/static\s*(?=\{)/))
            {
                context.tokens.push({ start: blockStart.offset, end: blockStart.offset + 'static'.length, type: 'keyword' });
                const body = new BraceBlockStatementPlugin<TNative>().parse(source, context, parser);
                if (!body.success || !body.output)
                    return context;
                const loc = { start: blockStart, end: source.getPosition() };
                const block = body.output as Located & BlockStatement;
                const blockName = `tsn_static_block${staticBlocks++}`;
                // (it gives a value, so that the field it initializes has a type)
                (block.statements as unknown[]).push({ statementKind: 'return', value: Object.assign(new ConstantExpression(0), { loc }), loc });
                methods.push({
                    type: 'function-declaration', name: blockName, isAsync: false, isOwned: false, parameters: [], returnType: undefined, generic: undefined,
                    body: block, visibility: 'public', static: true, loc,
                } as unknown as Located & ClassMethod<TNative>);
                const call = Object.assign(new CallExpression(
                    Object.assign(new ParameterExpression(name), { loc }) as any,
                    Object.assign(new ConstantExpression(blockName), { loc }) as any, [], false), { loc });
                properties.push({ statementKind: 'class-property', name: `${blockName}$done`, optional: false, visibility: 'public', static: true, readonly: false, initializer: call, loc } as unknown as ClassProperty<Type<TNative>>);
                source.skipWhitespaceAndComments(context.tokens);
                continue;
            }

            // Parse a class member using the plugins
            const member = parseInModifierScope(parser, modifiers, () => parser.parse<Located & (ClassProperty<Type<TNative>> | ClassMethod<TNative> | ClassAccessor<Type<TNative>>)>(source, context, parser));

            if (!member.success)
            {
                return context//.reportRecoverableError(`Failed to parse class member: ${member.diagnostics.map(formatAnalysisError).join(', ')}`, source.getPosition());
            }

            // Categorize the member based on its statementKind
            const kind: string | undefined = member.output && 'statementKind' in member.output ? member.output?.statementKind : member.output?.type;

            switch (kind)
            {
                case 'class-property':
                    properties.push(member.output as ClassProperty<Type<TNative>>);
                    source.skipWhitespaceAndComments(context.tokens);
                    parser.tryReadEndOfStatement(source);
                    break;
                case 'function-declaration':
                    if (member.output!.name === 'constructor' && !member.output!.static)
                        constructor = member.output as Located & ClassMethod<TNative>;
                    else
                        methods.push(member.output as Located & ClassMethod<TNative>);
                    break;

                case 'class-accessor':
                    accessors.push(member.output as Located & ClassAccessor<Type<TNative>>);
                    source.skipWhitespaceAndComments(context.tokens);
                    parser.tryReadEndOfStatement(source);
                    break;

                case 'class-index-signature':
                    {
                        const signature = member.output as unknown as { keyType: Type<TNative>; valueType: Type<TNative> };
                        indexSignature = { keyType: signature.keyType, valueType: signature.valueType };
                        source.skipWhitespaceAndComments(context.tokens);
                        parser.tryReadEndOfStatement(source);
                    }
                    break;
            }

            source.skipWhitespaceAndComments(context.tokens);
        }

        if (!source.read('}'))
        {
            return context.reportRecoverableError(`Expected '}' to close class body`, source.getPosition());
        }

        // Exit class-members mode
        if (!context.exitMode('class-members').success)
            return context;

        const statement: Located & ClassDeclaration<TNative> = {
            statementKind: 'class-declaration',
            modifiers,
            name,
            properties,
            methods,
            accessors,
            constructor,
            extends: bases[0],
            implements: ifaces.length > 0 ? ifaces : undefined,
            indexSignature,
            types: gen?.output?.kind === 'generic' ? gen?.output?.typeParams : undefined,
            loc: { start, end: source.getPosition() }
        };

        return context.pass(statement);
    }
}
