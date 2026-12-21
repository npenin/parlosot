import type { LLVMIRGlobal } from '../llvm-ir-ast.js';
import { LLVMRenderPlugin } from './types.js';


export class GlobalRenderPlugin extends LLVMRenderPlugin<LLVMIRGlobal>
{
    constructor()
    {
        super((input) =>
        {
            return input.kind === 'global';
        }, (node, context, walker) =>
        {
            if (node.type.kind === 'struct'
                && (node.name.startsWith('%') || node.name.startsWith('class.')))
            {
                const name = node.name.startsWith('%') ? node.name : `%${node.name}`;
                return context.pass(`${name} = type ${walker.renderType({ kind: 'type', fields: [...node.type.fields.values()] })}`);
            }
            if (node.name.startsWith('%') && node.type.kind === 'opaque')
                return context.pass(`${node.name} = type opaque`);

            if (node.external)
                return context.pass(`@${node.name} = external global ${walker.renderType(node.type)}`);
            return context.pass(`@${node.name} = ${node.linkage ? `${node.linkage} ` : ''}${node.unnamedAddr ? 'unnamed_addr ' : ''}${node.isConst ? 'constant' : 'global'} ${walker.renderType(node.type)} ${node.value ? walker.renderValue(node.value) : 'zeroinitializer'}${node.align ? `, align ${node.align}` : ''}`);
        });
    }
}
