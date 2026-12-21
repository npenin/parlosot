import type { PipelineRunResult } from '../../index.js';
import type { LLVMIRModule } from '../llvm-ir-ast.js';
import { LLVMRenderPlugin, type LLVMAstNode } from './types.js';


export class ModuleRenderPlugin extends LLVMRenderPlugin<LLVMIRModule>
{
    constructor()
    {
        super((input: LLVMAstNode): input is LLVMIRModule =>
        {
            return input.kind === 'module';
        },

            (node, context, walker): PipelineRunResult<string> =>
            {
                let result = node.target ? `target datalayout = "${node.target.dataLayout}"\ntarget triple = "${node.target.triple}"\n` : '';
                for (const global of node.globals ?? [])
                {
                    const inst = walker['llvm-serialize'](global, context, walker);
                    if (!inst.success)
                        return inst;
                    result += `${inst.output}\n`;
                }
                for (const func of node.functions ?? [])
                {
                    const inst = walker['llvm-serialize'](func, context, walker);
                    if (!inst.success)
                        return inst;
                    result += inst.output;
                }
                if (node.constructors?.length)
                {
                    const entry = '{ i32, void ()*, i8* }';
                    let entries = '';
                for (let constructorIndex = 0; constructorIndex < node.constructors.length; constructorIndex++)
                {
                    const constructor = node.constructors[constructorIndex]!;
                    if (constructorIndex > 0)
                        entries += ', ';
                    entries += `${entry} { i32 ${constructor.priority}, void ()* @${constructor.name}, i8* null }`;
                }
                    result += `@llvm.global_ctors = appending global [${node.constructors.length} x ${entry}] [${entries}]\n`;
                }
                if (node.flags?.length)
                {
                    result += `!llvm.module.flags = !{${node.flags.map((_, index) => `!${index}`).join(', ')}}\n`;
                    for (let index = 0; index < node.flags.length; index++)
                        result += `!${index} = !{i32 ${node.flags[index]!.behavior}, !"${node.flags[index]!.name}", i32 ${node.flags[index]!.value}}\n`;
                }
                // a class declared opaque when it was first met by name and defined later in this module: the definition stands alone
                for (const declaration of result.match(/^%class\.[A-Za-z0-9_$.\-]+ = type opaque$/gm) ?? [])
                {
                    const className = declaration.slice(0, declaration.length - ' = type opaque'.length);
                    if (result.includes(`\n${className} = type {`) || result.startsWith(`${className} = type {`))
                        result = result.replace(`${declaration}\n`, '');
                }
                // a class named in a signature or an unused padding value (`%class.RegExp* null`) that this module never defines is opaque here
                const definedClasses: string[] = [];
                for (const definition of result.match(/^%class\.[A-Za-z0-9_$.\-]+ = type/gm) ?? [])
                    definedClasses.push(definition.slice(0, definition.length - ' = type'.length));
                const referencedClasses: string[] = [];
                for (const reference of result.match(/%class\.[A-Za-z0-9_$.\-]+/g) ?? [])
                    if (referencedClasses.indexOf(reference) < 0)
                        referencedClasses.push(reference);
                let opaque = '';
                for (const className of referencedClasses)
                    if (definedClasses.indexOf(className) < 0)
                        opaque += `${className} = type opaque\n`;
                return context.pass(opaque + result);
            });
    }
}
