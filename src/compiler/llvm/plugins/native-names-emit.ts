import { i32Type, i8Type, type LLVMIRType, type LLVMIRValue } from '../../../llvm-adapter/llvm-ir-ast.js';
import { lookupRegisteredClass } from '../../semantic/plugins/type-inference/_inheritance.js';
import type { ClassType } from '../../semantic/plugins/type-inference/_types.js';
import { utf8Bytes } from '../../../shared/utf8.js';
import type { LLVMCodeGenContext } from '../codeGenContext.js';

/** the names of the instance members of `cls`, inherited ones included (an accessor by its own name, not those of the methods it became) */
function memberNames(cls: ClassType<LLVMIRType>): string[]
{
    const generated = new Set<string>();
    for (const name of cls.accessors?.keys() ?? [])
        generated.add(`__get_${name}`).add(`__set_${name}`);
    const names: string[] = [];
    for (const name of cls.instanceType.properties.keys())
        if (typeof name === 'string' && !generated.has(name))
            names.push(name);
    return names;
}

/**
 * The names of the members of the native class behind the struct `structName` (`class.Token`), for the runtime (native-names.tsn): the class and
 * each member, all followed by a line feed. One constant for each class, made when a first instance becomes a value. Undefined for anything else.
 */
export function emitMemberNames(context: LLVMCodeGenContext, structName: string): LLVMIRValue | undefined
{
    const className = structName.replace(/^class\./, '');
    const cls = lookupRegisteredClass(className) as ClassType<LLVMIRType> | undefined;
    if (!cls?.native)
        return undefined;
    const text = `${[className, ...memberNames(cls)].join('\n')}\n\0`;
    const type = { kind: 'array' as const, elementType: i8Type, count: utf8Bytes(text).length };
    const name = `${className}.member_names`;
    if (!context.module.globals.some(global => global.name === name))
        context.module.globals.push({ kind: 'global', name, type, value: { kind: 'const-string', value: text, type }, isConst: true, linkage: 'linkonce_odr' });
    const result = context.nextSSA();
    const zero: LLVMIRValue = { kind: 'const-int', value: 0, type: i32Type };
    context.currentBlock!.instructions.push({ kind: 'gep', result, type, ptr: { kind: 'var', name: `@${name}`, type: { kind: 'ptr', to: type } }, indices: [zero, zero] });
    return { kind: 'ssa', name: result, type: { kind: 'ptr', to: i8Type } };
}
