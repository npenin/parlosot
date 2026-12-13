import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import type { EnumDeclaration } from '../../../plugins/statements/enum-declaration.js';
import type { ExportDeclaration } from '../../../plugins/statements/export-declaration.js';
import type { TypeInferenceAnalyzer, TypeInferenceContext } from '../type-inference.js';
import { extendWalker, type PipelineRunResult } from '../../../../pipeline/types.js';
import type { Located, LocatedASTNode } from '../../../../shared/extensions.js';
import type { EnumType, Type } from './_types.js';

export class TypeInferenceEnumDeclarationPlugin
    extends extendWalker<'inferType', TypeInferenceContext<any>, LocatedASTNode, Located & (EnumDeclaration | ExportDeclaration), LocatedASTNode, LocatedASTNode, Located & ExpressionLite, TypeInferenceAnalyzer<any>>('inferType',
        function (node: LocatedASTNode): node is Located & (EnumDeclaration | ExportDeclaration)
        {
            return 'statementKind' in node && (node.statementKind === 'enum-declaration' || node.statementKind === 'export-declaration' && 'declaration' in node && typeof node.declaration === 'object' && node.declaration !== null && 'statementKind' in node.declaration && node.declaration.statementKind === 'enum-declaration');
        },
        function (node: Located & (EnumDeclaration | ExportDeclaration), context: TypeInferenceContext<any>): PipelineRunResult<LocatedASTNode>
        {
            const declaration = node.statementKind === 'enum-declaration' ? node : (node as ExportDeclaration).declaration as EnumDeclaration;
            // members without an initializer count up from the previous numeric one
            const members = new Map<string, number | string>();
            let next = 0;
            for (const member of declaration.members)
            {
                const value = member.value ?? next;
                if (typeof value === 'number')
                    next = value + 1;
                members.set(member.name, value);
            }
            const type: EnumType = {
                kind: 'enum',
                name: declaration.name,
                members,
                underlying: declaration.underlying
            };

            context.registerVariable({
                name: declaration.name,
                type,
                mutable: false,
                exported: node.statementKind === 'export-declaration'
            });

            return context.pass(node);
        })
{ }
