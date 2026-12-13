import { arrayStructName } from '../../../runtime-classes.js';
import { ensureArrayType } from '../parser/array-emit.js';
import type { LLVMIRModule, LLVMIRType } from '../../../../llvm-adapter/llvm-ir-ast.js';
import { LLVMEmitPlugin, type CompilerResult } from '../../emit-plugin.js';

import type { LLVMCodeGenContext } from '../../codeGenContext.js';
import { isStandardLibrary } from '../stdlib-handler.js';
import path from 'node:path';
import { ImportResolverAnalyzer, resolveImportPath } from '../../../semantic/plugins/resolve-import/root.js';
import type { ImportDeclaration } from '../../../plugins/statements/import-declaration.js';

import type { Located, LocatedASTNode } from '../../../../shared/extensions.js';
import { isRuntimeSource } from '../../../../shared/source-root.js';

export class ImportDeclarationEmitPlugin
    extends LLVMEmitPlugin<Located & ImportDeclaration>
{
    can_emit(expression: LocatedASTNode): expression is Located & ImportDeclaration
    {
        return 'statementKind' in expression && expression.statementKind === 'import-declaration';
    }

    emit(statement: ImportDeclaration, context: LLVMCodeGenContext, walker: LLVMEmitPlugin): CompilerResult
    {
        // if (isStandardLibrary(statement.from))
        // {
        //     return context;
        // }

        // the imported module must be fully compiled (struct layouts, symbols) before this module is emitted
        // (a module only types are imported from adds nothing to the program: it is not compiled for them)
        const typesOnly = statement.imports.length > 0 && statement.imports.every(specifier => specifier.typeOnly);
        if (!typesOnly && !isStandardLibrary(statement.from) && context.options.compiledModules)
        {
            // (what it throws goes up: caught here, the module would stay half compiled and be typed again over its rewritten tree)
            ImportResolverAnalyzer.importModule(resolveImportPath(statement.from, path.dirname(context.options.source ?? process.cwd())), context.options);
        }

        for (const spec of statement.imports)
        {
            const localName = spec.alias || spec.name;
            // exported symbols are not mangled: an aliased import maps back to the exported name
            const mangledName = spec.name;
            if (mangledName !== localName)
                context.registerImportMapping(localName, mangledName);
            this.importClassLayout(spec.name, context);
            this.importGlobal(spec.name, localName, statement.from, context);
            const variable = context.lookupVariable(localName);
            if (variable?.type.kind === 'function' && !context.module.functions.some(existing => existing.name === mangledName))
            {
                const importedParameters: { name: string; type: any }[] = [];
                for (let parameterIndex = 0; parameterIndex < variable.type.parameters.length; parameterIndex++)
                {
                    const p = variable.type.parameters[parameterIndex]!;
                    importedParameters.push({ name: p.name as string, type: p.type.kind === 'native' ? p.type.native : { kind: 'opaque' } });
                }
                context.module.functions.push({
                    blocks: [],
                    kind: 'function',
                    name: mangledName,
                    returnType: variable.type.returnType.kind === 'native' ? variable.type.returnType.native : { kind: 'opaque' },
                    parameters: importedParameters,
                });
            }
        }
        return context;
    }

    /** `import { k }` where `k` is an exported module-level `const` / `let`: reads load the other module's global */
    private importGlobal(name: string, localName: string, from: string, context: LLVMCodeGenContext): void
    {
        if (isStandardLibrary(from))
            return;
        const variable = context.lookupVariable(localName) as { isGlobal?: boolean; isExternal?: boolean; ssa?: string } | undefined;
        if (!variable?.isExternal)
            return;
        // an imported FUNCTION is called by name: a global of the same name in another module (a closure cell) is that module's own
        const variableType = (variable as { type?: { kind?: string; native?: { kind?: string; to?: { name?: string } } } }).type;
        if (variableType?.kind === 'function' || (variableType?.kind === 'native' && variableType.native?.kind === 'ptr' && variableType.native.to?.name === 'class.Closure'))
            return;
        for (const mdule of context.options.compiledModules?.values() ?? [])
        {
            const global = (mdule.output?.ir as LLVMIRModule | undefined)?.globals?.find(candidate => candidate.name === name && candidate.type.kind !== 'struct' && !candidate.external);
            if (!global)
                continue;
            if (!context.module.globals.some(existing => existing.name === name))
                context.module.globals.push({ kind: 'global', name, type: global.type, external: true });
            // a number or boolean of the program is held in a slot there, and is read here as in its own module (box-storage.ts)
            const element = (global as { boxedElement?: LLVMIRType }).boxedElement;
            if (element)
            {
                const declared = context.module.globals.find(existing => existing.name === name)!;
                Object.assign(declared, { type: element, boxedElement: element });
                Object.assign(variable, { type: { kind: 'native', native: element } });
            }
            Object.assign(variable, { isGlobal: true, ssa: name });
            // the struct the global points to must be declared here too (`%class.JSObject` for a plain-class instance)
            const target = global.type.kind === 'ptr' ? global.type.to : undefined;
            if (target?.kind === 'struct')
            {
                if (target.name === arrayStructName())
                    ensureArrayType(context);
                else if (!context.module.globals.some(existing => existing.name === target.name))
                    this.importClassLayout(String(target.name).replace(/^class\./, ''), context);
            }
            return;
        }
        // the exporting module has not been emitted yet (an import cycle): its `export const name` is a global of the type the import was lowered to
        if (variable && (variable.ssa === undefined || variable.ssa === name))
        {
            let declared = false;
            // the runtime's own modules are native code: only the program's globals are held boxed (box-storage.ts)
            let ofRuntime = false;
            const knownModules = context.options.compiledModules;
            if (knownModules)
                for (const [modulePath, mdule] of knownModules)
                {
                    if (mdule.output?.exports?.[name]?.kind === 'function')
                        continue;
                    const moduleStatements = mdule.output?.program?.statements;
                    if (!moduleStatements)
                        continue;
                    for (const statement of moduleStatements)
                    {
                        const written = statement as { statementKind?: string; exported?: boolean; declaration?: { statementKind?: string; name?: unknown } };
                        // `export const name`, or a declaration listed by `export { name }` (marked `exported`)
                        const candidate = (written.statementKind === 'export-declaration' ? written.declaration
                            : written.exported ? written : undefined) as { statementKind?: string; name?: unknown } | undefined;
                        if (candidate?.statementKind === 'variable-declaration' && candidate.name === name)
                        {
                            declared = true;
                            ofRuntime = isRuntimeSource(modulePath);
                        }
                    }
                }
            const native = (variable as { type?: { kind?: string; native?: unknown } }).type;
            if (declared && native?.kind === 'native' && native.native)
            {
                if (!context.module.globals.some(existing => existing.name === name))
                {
                    const type = native.native as LLVMIRModule['globals'][number]['type'];
                    const kind: string = (type as { kind: string }).kind;
                    const global = { kind: 'global' as const, name, type, external: true };
                    // a number or boolean is in a slot where it is defined: unboxed on each read here too
                    if (!ofRuntime && (kind === 'double' || kind === 'i1'))
                        Object.assign(global, { boxedElement: type });
                    context.module.globals.push(global);
                }
                Object.assign(variable, { isGlobal: true, ssa: name });
            }
        }
    }

    /**
     * If `name` is a class whose struct was emitted by an already compiled
     * module, copy the struct definition into this module and register its
     * field layout, so field accesses (GEPs) on imported instances resolve.
     */
    private importClassLayout(name: string, context: LLVMCodeGenContext): void
    {
        const structName = `class.${name}`;
        for (const mdule of context.options.compiledModules?.values() ?? [])
        {
            const ir = mdule.output?.ir as LLVMIRModule | undefined;
            const struct = ir?.globals?.find(global => global.name === structName && global.type.kind === 'struct');
            if (struct?.type.kind !== 'struct')
                continue;

            if (!context.module.globals.some(global => global.name === structName))
                context.module.globals.push(struct);
            const classFields: { name: string; type: any }[] = [];
            const structFields = (struct.type as unknown as { fields: Map<string, any> }).fields;
            for (const fieldName of structFields.keys())
                classFields.push({ name: fieldName, type: structFields.get(fieldName) });
            context.registerClassFields(name, classFields);
            // a struct is only usable with the structs its fields point to (`ptr[]` fields need the array struct)
            for (const fieldType of (struct.type as unknown as { fields: Map<string, any> }).fields.values())
            {
                const target = fieldType.kind === 'ptr' ? fieldType.to : undefined;
                if (target?.kind !== 'struct' || target.name === structName)
                    continue;
                if (target.name === arrayStructName())
                    ensureArrayType(context);
                else if (!context.module.globals.some(global => global.name === target.name))
                    this.importClassLayout(String(target.name).replace(/^class\./, ''), context);
            }
            return;
        }
    }
}
