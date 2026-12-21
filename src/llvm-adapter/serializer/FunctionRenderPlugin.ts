import type { LLVMIRFunction } from '../llvm-ir-ast.js';
import { attributeText, LLVMRenderPlugin } from './types.js';


export class FunctionRenderPlugin extends LLVMRenderPlugin<LLVMIRFunction>
{
    constructor()
    {
        super((input) =>
        {
            return input.kind === 'function';
        },

            (node, context, walker) =>
            {
                const params = node.parameters.map(p => p.type.kind === 'vararg' ? '...' : `${walker.renderType(p.type)} ${attributeText(p.attributes)}%${p.name}`).join(', ');
                if (node.blocks.length === 0)
                    return context.pass(`declare ${node.visibility ? `${node.visibility} ` : ''}${attributeText(node.returnAttributes)}${walker.renderType(node.returnType)} @${node.name}(${params})${node.unnamedAddr ? ' unnamed_addr' : ''}${node.attributes?.length ? ` ${node.attributes.join(' ')}` : ''};\n`);

                let result = `define ${node.linkage === 'internal' || node.linkage === 'linkonce_odr' ? `${node.linkage} ` : ''}${node.visibility ? `${node.visibility} ` : ''}${attributeText(node.returnAttributes)}${walker.renderType(node.returnType)} @${node.name}(${params})${node.unnamedAddr ? ' unnamed_addr' : ''}${node.attributes?.length ? ` ${node.attributes.join(' ')}` : ''}${node.personality ? ` personality i8* @${node.personality}` : ''} {\n`;
                for (const block of node.blocks)
                {
                    const inst = walker['llvm-serialize'](block, context, walker);
                    if (!inst.success)
                        return inst;
                    result += inst.output;
                }
                result += '}\n';
                return context.pass(result);
            });
    }
}
