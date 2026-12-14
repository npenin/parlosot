/**
 * Export statement plugin.
 */

import { asFailure, asStatement, ParseContext, type Parser, type StringCursor } from '../../../parser/parser.js';

import { Token } from '../../../parser/helpers/token.js';
import type { StatementParserPlugin } from '../../../shared/statement-plugin.js';
import type { Statement } from '../../../parser/statements/index.js';
import type { ExpressionLite } from '../../../parser/expressions/expression.js';
import type { ASTNode, Located, LocatedASTNode } from '../../../shared/extensions.js';
import { ImportDeclarationPlugin, type ImportDeclaration } from './import-declaration.js';
import type { ParameterExpression } from '../../../parser/expressions/index.js';

export interface ExportDeclaration extends Statement
{
    readonly statementKind: 'export-declaration';
    exports: ExportSpecifier[];
    declaration: ASTNode | undefined;
    // exportAll: boolean;
    // exportAllAs: string | undefined;
}

export interface ExportSpecifier
{
    readonly name: string;
    readonly alias: string | undefined;
    readonly typeOnly?: boolean | undefined;
}

const exportToken = new Token('export');

export class ExportDeclarationPlugin<TType> implements StatementParserPlugin<ExportDeclaration, TType>
{

    initializeParser(parser: Parser<TType>): void
    {
        exportToken.registerKeyword(parser);
    }

    can_parse(source: StringCursor, context: ParseContext, parser: Parser<TType>, previous?: Located & ExpressionLite): boolean
    {
        return context.currentMode === 'declaration' && exportToken.can_parse(source, /\s/);
    }

    parse(source: StringCursor, context: ParseContext, parser: Parser<TType>)
    {
        source.skipWhitespaceAndComments(context.tokens);

        const start = source.getPosition();
        if (!exportToken.parse(source))
        {
            return context.reportRecoverableError(`Expected 'export' keyword`, source.getPosition());
        }

        context.tokens.push({ start: start.offset, end: source.offset, type: 'keyword' })

        source.skipWhitespaceAndComments(context.tokens);

        const exports: ExportSpecifier[] = [];
        let exportAll = false;
        let exportAllAs: string | undefined;
        let typeOnly = false;

        const isDefaultExport = source.read('default');
        if (isDefaultExport)
            source.skipWhitespaceAndComments(context.tokens);

        const exportOffset = source.offset;

        if (source.read('type'))
        {
            typeOnly = true;
            source.skipWhitespaceAndComments(context.tokens);
        }

        const firstChar = source.char;

        const statement: Partial<Located & ExportDeclaration> = {
            statementKind: 'export-declaration',
            exports,
        };

        if (firstChar === '{' || firstChar === '*')
        {
            exportAll = firstChar === '*';

            // `export *` must be followed by `from '...'`; `export { ... }` may
            // stand alone as a local re-export. Reuses import's specifier + from
            // grammar wholesale, including its own optional-semicolon handling
            // when a `from` clause is present.
            const result = ImportDeclarationPlugin.parseModuleSpecifier(source, context, parser, {
                typeOnly: typeOnly,
                fromRequired: exportAll,
                starRequiresAlias: false
            });
            if (!result.success || !result.output)
                return asFailure<ExportDeclaration>(result);

            const { imports, from } = result.output;

            if (exportAll)
            {
                // parseModuleSpecifier pushed exactly one entry for '* [as ns]'
                exportAllAs = imports[0]?.alias;
            }
            else
            {
                exports.push(...imports.map(i => ({ name: i.name, alias: i.alias, typeOnly: i.typeOnly })));
            }

            // statement.exportAll = exportAll;
            // statement.exportAllAs = exportAllAs;
            statement.loc = { start, end: source.getPosition() };

            if (from !== undefined)
            {
                statement.declaration = {
                    statementKind: 'import-declaration',
                    imports,
                    from,
                    loc: { start, end: source.getPosition() }
                } as Located & ImportDeclaration;
            }


            parser.tryReadEndOfStatement(source);
            return context.pass(statement);
        }
        else
        {
            source.offset = exportOffset;
            context.enterMode('exports')
            // Export declaration: export function foo() { }
            const declarationResult = parser.parse(source, context, parser);
            if (!declarationResult.success || !declarationResult.output)
                return asFailure<ExportDeclaration>(declarationResult);
            if (isDefaultExport && 'type' in declarationResult.output)
            {
                statement.exports!.push({ name: (declarationResult.output as ParameterExpression<any>).name, alias: 'default' });
                // `export default function f`: the function is declared here too, not only named
                if (declarationResult.output.type === 'function-declaration')
                    statement.declaration = declarationResult.output;
            }
            else
                statement.declaration = declarationResult.output;
            context.exitMode('exports')
        }

        // statement.exportAll = exportAll;
        // statement.exportAllAs = exportAllAs;
        statement.loc = { start, end: source.getPosition() };

        parser.tryReadEndOfStatement(source);

        return context.pass(statement);
    }
}