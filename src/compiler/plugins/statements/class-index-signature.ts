/**
 * Class index signature member plugin.
 * Parses `[index: number]: T;` in a class body (only in 'class-members' mode): what indexing an instance gives, as in TypeScript.
 */

import { ParseContext, type Parser, type StringCursor } from '../../../parser/parser.js';
import type { NoPhaseSupport, PipelineContext, PipelineRunResult } from '../../../pipeline/types.js';
import type { ParserWalkerPlugin } from '../../../shared/parser-plugin.js';
import type { ExpressionLite } from '../../../parser/expressions/expression.js';
import type { Statement } from '../../../parser/statements/index.js';
import type { Located } from '../../../shared/extensions.js';
import type { Type } from '../../semantic/plugins/type-inference/_types.js';

export interface ClassIndexSignature<TNative>
{
    statementKind: 'class-index-signature';
    keyName: string;
    keyType: Type<TNative>;
    valueType: Type<TNative>;
    readonly: boolean;
}

const indexSignatureStart = /(readonly\s+)?\[\s*[A-Za-z_$][A-Za-z0-9_$]*\s*:/;
const keyName = /[A-Za-z_$][A-Za-z0-9_$]*/;

export class ClassIndexSignaturePlugin<TNative = string> implements ParserWalkerPlugin<Located & ClassIndexSignature<TNative>, TNative>
{
    can_walk(node: ExpressionLite | Statement): node is Located & ClassIndexSignature<TNative>
    {
        return 'statementKind' in node && (node as { statementKind?: string }).statementKind === 'class-index-signature';
    }

    walk(_signature: ClassIndexSignature<TNative>, context: PipelineContext<any>, _composer: NoPhaseSupport<ExpressionLite | Statement>): PipelineRunResult
    {
        return context;
    }

    can_parse(source: StringCursor, context: ParseContext): boolean
    {
        if (context.currentMode !== 'class-members')
            return false;
        const view = source.freeze() as StringCursor;
        view.skipWhitespaceAndComments(context.tokens);
        return !!view.exec(indexSignatureStart);
    }

    parse(source: StringCursor, context: ParseContext, parser: Parser<TNative>)
    {
        source.skipWhitespaceAndComments(context.tokens);
        const start = source.getPosition();
        const readonly = source.read('readonly');
        source.skipWhitespaceAndComments(context.tokens);
        source.read('[');
        source.skipWhitespaceAndComments(context.tokens);
        const name = source.exec(keyName)?.[0];
        if (!name)
            return context.reportRecoverableError('Expected the name of the index', source.getPosition());
        source.skipWhitespaceAndComments(context.tokens);
        source.read(':');
        source.skipWhitespaceAndComments(context.tokens);
        const keyType = parser.parseType(source, context);
        if (!keyType.success || !keyType.output)
            return context.reportRecoverableError('Expected the type of the index', source.getPosition());
        source.skipWhitespaceAndComments(context.tokens);
        if (!source.read(']'))
            return context.reportRecoverableError("Expected ']' after the index", source.getPosition());
        source.skipWhitespaceAndComments(context.tokens);
        if (!source.read(':'))
            return context.reportRecoverableError("Expected ':' and the type an index gives", source.getPosition());
        source.skipWhitespaceAndComments(context.tokens);
        const valueType = parser.parseType(source, context);
        if (!valueType.success || !valueType.output)
            return context.reportRecoverableError('Expected the type an index gives', source.getPosition());
        const signature: Located & ClassIndexSignature<TNative> = {
            statementKind: 'class-index-signature',
            keyName: name,
            keyType: keyType.output as Type<TNative>,
            valueType: valueType.output as Type<TNative>,
            readonly,
            loc: { start, end: source.getPosition() },
        };
        return context.pass(signature as never);
    }
}
