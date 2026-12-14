import { JavaScriptStatementPlugin } from '../../emit-plugin.js';
import { sourceMapEntry } from '../../source-map.js';
import { writeExport } from '../../modules.js';
import type { Statement } from '../../../../parser/statements/index.js';
import type { ImportDeclaration } from '../../../plugins/statements/import-declaration.js';
import type { Located, LocatedASTNode } from '../../../../shared/extensions.js';
import type { PipelineRunResult } from '../../../../pipeline/types.js';
import type { JavaScriptContext } from '../../context.js';
import type { JavaScriptCodeGenerator } from '../../code-generator.js';
import type { SourceMapEntry } from '../../source-map.js';

type ExportStatement = Located & {
    statementKind: string;
    declaration?: Statement;
    exports?: { name: string; alias?: string; typeOnly?: boolean }[];
};

export class ExportDeclarationStatementPlugin extends JavaScriptStatementPlugin<ExportStatement>
{
    matches(node: LocatedASTNode): node is ExportStatement
    {
        return 'statementKind' in node && node.statementKind === 'export-declaration';
    }

    emit(node: ExportStatement, context: JavaScriptContext, root: JavaScriptCodeGenerator): PipelineRunResult<string>
    {
        const declaration = node.declaration;
        if (declaration)
        {
            if (declaration.statementKind === 'import-declaration')
                return context.pass(writeExport(node, declaration as unknown as ImportDeclaration, false, context.sourceText));
            const emitted = root.statement(declaration, context);
            // `export default function f`
            const keyword = node.exports?.[0]?.alias === 'default' ? 'export default' : 'export';
            return context.pass(emitted ? `${keyword} ${emitted}` : '');
        }
        return context.pass(node.exports?.length ? writeExport(node, undefined, false, context.sourceText) : '');
    }

    sourceMappings(statement: Statement, node: Statement, text: string, line: number, context: JavaScriptContext, root: JavaScriptCodeGenerator): SourceMapEntry[] | undefined
    {
        const declaration = (node as unknown as ExportStatement).declaration;
        if (!declaration)
            return undefined;
        if (declaration.statementKind !== 'import-declaration')
        {
            const specific = root.statementPlugin(declaration, context)?.exportedSourceMappings(statement, declaration, text, line, context);
            if (specific)
                return specific;
        }
        const mapping = sourceMapEntry(declaration, line);
        return mapping ? [mapping] : [];
    }

    commentSource(statement: Statement): string | undefined
    {
        const declaration = (statement as unknown as ExportStatement).declaration;
        if (!declaration || declaration.statementKind === 'import-declaration')
            return undefined;
        return statement.loc?.start.source ?? declaration.loc?.start.source;
    }
}
