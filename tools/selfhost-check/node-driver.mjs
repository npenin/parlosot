// the same steps as `driver.tsn`, on Node: the reference for `run.mjs`
import { writeFileSync } from 'node:fs';
import { boxSignatures } from '../../dist/compiler/llvm/box-storage.js';
import { LLVMNodeRenderEngine } from '../../dist/llvm-adapter/serializer/core-renderer.js';
import { DefaultPipelineContext } from '../../dist/pipeline/context.js';
import { Parser } from '../../dist/parser/parser.js';
import { ExtensionLoader } from '../../dist/shared/extensions/extension-loader.js';
import { BaseExtension, MathExtension, LogicExtension, CoreStatementsExtension, TypeScriptExtension } from '../../dist/extensions/index.js';
import { Compiler } from '../../dist/compiler/compiler.js';
import { ImportResolverAnalyzer } from '../../dist/compiler/semantic/plugins/resolve-import/root.js';
import { createLLVMExtension } from '../../dist/extensions/llvm.js';

export function main()
{
    const input = process.argv[2] ?? 'examples/hello-world.tsn';
    const outDir = process.argv[3] ?? 'node-ir';
    const loader = new ExtensionLoader();
    loader.registerExtension(BaseExtension);
    loader.registerExtension(MathExtension);
    loader.registerExtension(LogicExtension);
    loader.registerExtension(CoreStatementsExtension);
    loader.registerExtension(TypeScriptExtension);
    loader.registerExtension(createLLVMExtension('full'));
    console.log("extensions");
    const compiler = new Compiler({ ...loader.options, loader, source: input, target: 'compiler/llvm' });
    console.log("compiler");
    const parser = new Parser(compiler.options);
    loader.registerPlugin(parser);
    compiler.options.loader.initializeOptions(compiler.options);
    for (const phase of compiler.options.phases) console.log(phase);
    console.log("importing");
    const result = ImportResolverAnalyzer.importModule(input, compiler.options);
    const diagnostics = result.diagnostics;
    for (let i = 0; i < diagnostics.length; i++)
        console.log(diagnostics[i].message);
    console.log(result.success ? "compiled" : "failed");
    const program = [];
    for (const [path, record] of compiler.options.compiledModules.entries())
        if (record.success && record.output?.ir)
            program.push({ source: path, ir: record.output.ir });
    console.log('boxing');
    boxSignatures(program);
    const engine = new LLVMNodeRenderEngine();
    engine.initialize(loader);
    for (const { source, ir } of program)
    {
        console.log('serializing ' + source);
        const rendered = engine['llvm-serialize'](ir, new DefaultPipelineContext('llvm-serialize'));
        writeFileSync(outDir + '/' + source.split('/').join('_') + '.ll', rendered.output);
    }
    console.log('written');
    return result.success ? 0 : 1;
}
process.exitCode = main();
