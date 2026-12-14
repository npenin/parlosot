import { JavaScriptDeclarationPlugin } from '../../emit-plugin.js';
import { sourceMapEntriesForText } from '../../source-map.js';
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

export class JavaScriptExportDeclarationPlugin extends JavaScriptDeclarationPlugin<ExportStatement>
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
                return context.pass(writeExport(node, declaration as unknown as ImportDeclaration, true, context.sourceText));
            const emitted = root.declaration(declaration, context);
            return context.pass(node.exports?.[0]?.alias === 'default' ? emitted.replace('export declare ', 'export default ') : emitted);
        }
        return context.pass(node.exports?.length ? writeExport(node, undefined, true, context.sourceText) : '');
    }

    sourceMappings(statement: Statement, node: Statement, text: string, line: number, context: JavaScriptContext, root: JavaScriptCodeGenerator): SourceMapEntry[] | undefined
    {
        const declaration = (node as unknown as ExportStatement).declaration;
        if (!declaration)
            return sourceMapEntriesForText(statement, text, line, context.sourceText, context.tokens);
        return root.declarationPlugin(declaration, context)?.sourceMappings(statement, declaration, text, line, context, root);
    }

    commentSource(statement: Statement): string | undefined
    {
        const declaration = (statement as unknown as ExportStatement).declaration;
        if (!declaration || declaration.statementKind === 'import-declaration')
            return undefined;
        return statement.loc?.start.source ?? declaration.loc?.start.source;
    }
}
