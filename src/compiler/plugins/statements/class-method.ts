/**
 * Class method member plugin.
 * Parses method declarations in class bodies (only active in 'class-members' mode).
 */

import { asFailure, asStatement, ParseContext, type Parser, type StringCursor } from '../../../parser/parser.js';
import type { NoPhaseSupport, PipelineContext, PipelineRunResult } from '../../../pipeline/types.js';
import type { BlockStatement, ClassDeclaration, FunctionSignature } from '../../../parser/statements/index.js';
import type { Statement } from '../../../parser/statements/index.js';
import type { ExpressionLite } from '../../../parser/expressions/expression.js';
import type { ClassMethod } from '../../../parser/statements/class-member-types.js';
import { parseModifiers, type Modifiers, readMemberName } from './class-member-utils.js';
import type { Located } from '../../../shared/extensions.js';
import type { TypeExpression } from '../../../parser/types.js';
import { undefinedType, unknownType, type Type } from '../../semantic/plugins/type-inference/_types.js';
import type { ParserWalkerPlugin } from '../../../shared/parser-plugin.js';
import { FunctionDeclarationPlugin, prependDefaultParameterInit, type FunctionSignatureParseResult } from './function-declaration.js';
import { BraceBlockStatementPlugin } from './block-statement.js';
import { augmentResults } from '../../../pipeline/index.js';
import type { ConstantExpression } from '../../../parser/expressions/index.js';
import { augmentResults as augmentWalkResults } from '../../../pipeline/runner.js';
import { Token } from '../../../parser/helpers/token.js';
import { parseInModifierScope } from '../../../shared/modifier-scope.js';

export class ClassMethodPlugin<TNative = string> implements ParserWalkerPlugin<Located & ClassMethod<TNative>, TNative>
{
    can_walk(node: ExpressionLite | Statement): node is Located & ClassMethod<TNative>
    {
        return 'type' in node
            && node.type === 'function-declaration'
            && 'visibility' in node
            && 'static' in node;
    }

    walk(method: ClassMethod<TNative>, context: PipelineContext<any>, composer: NoPhaseSupport<ExpressionLite | Statement>): PipelineRunResult
    {
        if (method.body)
            return augmentWalkResults(context, composer.walk(method.body, context, composer));
        return context;
    }

    initializeParser(parser: Parser<TNative>): void
    {
        parser.registerScopedModifier({ modifier: 'Async', token: new Token('async') }, 'class-method');
        parser.registerScopedModifier({ modifier: 'Static', token: new Token('static') }, 'class-method');
        parser.registerScopedModifier({ modifier: 'Inline', token: new Token('inline') }, 'class-method');
        parser.nonReservedKeywords.add('inline');
    }

    can_parse(source: StringCursor, context: ParseContext, parser: Parser<TNative>, previous?: Located & ExpressionLite): boolean
    {
        // Only parse in class-members mode
        if (context.currentMode !== 'class-members')
        {
            return false;
        }

        // Check if we're at the start of a method by looking for identifier followed by '('
        const view = source.freeze();

        view.skipWhitespaceAndComments(context.tokens);

        const lookAheadModifiers = parseModifiers(view, context, { visibility: true, customModifiers: parser.modifiersByScope.get('class-method') });

        view.skipWhitespaceAndComments(context.tokens);
        // `*name() {}`: a generator method
        if (view.read('*'))
            view.skipWhitespaceAndComments(context.tokens);

        // Try to read an identifier
        let identifier = readMemberName(parser, view, context.clone());
        if (!identifier)
        {
            if (view.read('['))
            {
                const ccontext = context.clone();
                ccontext.enterMode('expressions');
                const exp = parser.parse(view, ccontext, parser);
                ccontext.exitMode('expressions');
                // augmentResults(context, exp);
                if (!exp.success)
                    return false;
                if (exp.output && 'type' in exp.output && exp.output.type === 'const')
                    if (view.read(']'))
                        identifier = (exp.output as ConstantExpression<string>).value;
                    else
                        return false;
                else
                    return false;
            }
            else
                return false;
        }
        view.skipWhitespaceAndComments(context.tokens);

        const ccontext = context.clone();
        const signature = parseInModifierScope(parser, lookAheadModifiers, () => FunctionDeclarationPlugin.parseFunctionSignature<TNative>(view, ccontext, parser, { name: identifier, allowReadonly: identifier === 'constructor', allowMemberVisibility: identifier === 'constructor' }));

        if (signature.success)
        {
            this.cachedSignature = { loc: { start: source.getPosition(), end: view.getPosition() }, signature, tokens: ccontext.tokens };
        }

        // A method must be followed by '(' (not ':' which would be a property)
        // Reserved words are valid member names in JS (`map.delete(key)`); in a class body, `name(` can only be a method.
        return signature.success;
    }

    private cachedSignature?: Located & { signature: FunctionSignatureParseResult<TNative>, tokens: ParseContext['tokens'] };

    parse(
        source: StringCursor,
        context: ParseContext,
        parser: Parser<TNative>,
        previous?: Located & ExpressionLite
    )
    {
        source.skipWhitespaceAndComments(context.tokens);

        const start = source.getPosition();
        // Parse visibility and static modifiers
        const modifiers = parseModifiers(source, context, { visibility: true, customModifiers: parser.modifiersByScope.get('class-method') });

        const isGenerator = source.read('*');
        if (isGenerator)
            source.skipWhitespaceAndComments(context.tokens);

        let nameStart = source.offset;
        let name = readMemberName(parser, source, context);
        if (!name)
        {
            if (source.read('['))
            {
                context.enterMode('expressions')
                const exp = parser.parse(source, context, parser);
                context.exitMode('expressions')
                // augmentResults(context, exp);
                if (!exp.success)
                    return exp;
                if (exp.output && 'type' in exp.output && exp.output.type === 'const')
                    if (source.read(']'))
                    {
                        nameStart = exp.output.loc!.start.offset;
                        name = (exp.output as ConstantExpression<string>).value;
                    }
                    else
                        return context.reportRecoverableError(`Expected method name`, source.getPosition());
                else
                    return context.reportRecoverableError(`Expected method name`, source.getPosition());
            }
            else

                return context.reportRecoverableError(`Expected method name`, source.getPosition());
        }
        // if (name === 'constructor')
        context.tokens.push({ start: nameStart, end: nameStart + name.length, type: 'function', modifiers: ['declaration'] });

        source.skipWhitespaceAndComments(context.tokens);

        let signature: FunctionSignatureParseResult<TNative>;
        if (this.cachedSignature?.loc.start.offset === start.offset && context.sourceFileName === this.cachedSignature.loc.start.source)
        {
            signature = this.cachedSignature.signature;
            context.tokens.push(...this.cachedSignature.tokens);
            source.offset = this.cachedSignature.loc.end.offset;
        }
        else
            signature = parseInModifierScope(parser, modifiers, () => FunctionDeclarationPlugin.parseFunctionSignature<TNative>(source, context, parser, { name, allowReadonly: name === 'constructor', allowMemberVisibility: name === 'constructor' }));
        if (!signature.success)
            return signature;

        source.skipWhitespaceAndComments(context.tokens);

        let overloads: FunctionSignatureParseResult<TNative>[] = [];
        while (true)
        {
            const newModifiers = parseModifiers(source, context, { visibility: true, customModifiers: parser.modifiersByScope.get('class-method') });

            const newName = readMemberName(parser, source);
            if (!newName && !newModifiers.visibility)
                break;

            const signature = FunctionDeclarationPlugin.parseFunctionSignature(source, context.clone(), parser, { name: newName, allowReadonly: name === 'constructor', allowMemberVisibility: name === 'constructor' });
            if (!signature.success)
                break;
            if (newModifiers.isAbstract !== modifiers.isAbstract)
            {
                context.reportWarning('One overload declared the method abstract, while another one did not', source.getPosition());
                modifiers.isAbstract = true;
            }
            if (newModifiers.isAsync !== modifiers.isAsync)
            {
                context.reportWarning('One overload declared the method async, while another one did not', source.getPosition());
                modifiers.isAsync = true;
            }
            if (newModifiers.isStatic !== modifiers.isStatic)
            {
                context.reportWarning('One overload declared the method static, while another one did not', source.getPosition());
                modifiers.isStatic = true;
            }
            if (newModifiers.visibility !== modifiers.visibility)
                if (newModifiers.visibility && !modifiers.visibility)
                    modifiers.visibility = newModifiers.visibility;
                else if (!newModifiers.visibility)
                    context.reportWarning('One overload declared the method ' + modifiers.visibility + ', while another one did not', source.getPosition());
                else
                    context.reportRecoverableError('Inconsistent visibility. One overload declared the method ' + newModifiers.visibility + ', while another one did declared it ' + modifiers.visibility, source.getPosition());

            if (newName !== name)
                context.reportRecoverableError(`${newName} must be ${name} to be a method overload`);
            augmentResults(context, signature);
            overloads.push(signature);
        }

        // with overloads, the body belongs to the last signature (the implementation), whose parameters are the widest
        const implementation = overloads.length ? overloads[overloads.length - 1]! : signature;
        let body: Located & BlockStatement | undefined;
        if (!source.read(';') && !modifiers.isAbstract)
        {
            const bodyResult = parseInModifierScope(parser, modifiers, () => new BraceBlockStatementPlugin<TNative>().parse(source, context, parser));
            // Parse body
            // const bodyResult = asStatement(parser.parseStatement(source, context), context);
            if (!bodyResult.success || !bodyResult.output)
                return asFailure<ClassMethod<TNative>>(bodyResult);

            body = bodyResult.output as Located & BlockStatement;
            prependDefaultParameterInit(implementation.output!.parameters, body, start);
        }
        const statement: ClassMethod<TNative> | FunctionSignature<TNative> = {
            type: 'function-declaration',
            name,
            isAsync: modifiers.isAsync ?? false,
            isOwned: modifiers.isOwned ?? false,
            parameters: implementation.output!.parameters,
            returnType: implementation.output!.returnType,
            ...(implementation.output!.returnBorrow ? { returnBorrow: implementation.output!.returnBorrow } : {}),
            generic: implementation.output?.typeParams,
            body: body,
            visibility: modifiers.visibility ?? 'public',
            static: modifiers.isStatic ?? false,
            ...(isGenerator ? { isGenerator: true } : {}),
            ...(modifiers.isInline ? { isInline: true } : {}),
            loc: { start, end: source.getPosition() }
        };

        return context.pass(statement);
    }
}
