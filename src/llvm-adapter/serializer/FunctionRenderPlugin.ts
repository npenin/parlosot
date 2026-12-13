import type { LLVMIRFunction } from '../llvm-ir-ast.js';
import { LLVMRenderPlugin } from './types.js';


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
                const params = node.parameters.map(p => p.type.kind === 'vararg' ? '...' : `${walker.renderType(p.type)} %${p.name}`).join(', ');
                if (node.blocks.length === 0)
                    return context.pass(`declare ${walker.renderType(node.returnType)} @${node.name}(${params})${node.attributes?.length ? ` ${node.attributes.join(' ')}` : ''};\n`);

                let result = `define ${node.linkage === 'internal' || node.linkage === 'linkonce_odr' ? `${node.linkage} ` : ''}${walker.renderType(node.returnType)} @${node.name}(${params})${node.attributes?.length ? ` ${node.attributes.join(' ')}` : ''} {\n`;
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
