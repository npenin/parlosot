import type { LLVMCodeGenContext } from '../../codeGenContext.js';
import type { CompilerResult, LLVMEmitPlugin, LLVMTypeInferenceContext } from '../../emit-plugin.js';
import type { BlockStatement, ClassDeclaration } from '../../../../parser/statements/index.js';
import { isValue, llvmVoidType, type LLVMIRBasicBlock, type LLVMIRInstruction, type LLVMIRModule, type LLVMIRType, type LLVMIRValue } from '../../../../llvm-adapter/llvm-ir-ast.js';
import type { Located, LocatedASTNode } from '../../../../shared/extensions.js';
import type { ClassType, NativeType } from '../../../semantic/plugins/type-inference/_types.js';
import { lookupRegisteredClass } from '../../../semantic/plugins/type-inference/_inheritance.js';
import { ParameterExpression } from '../../../../parser/expressions/parameter-expression.js';
import { ConstantExpression } from '../../../../parser/expressions/constant-expression.js';
import { coerceNumeric } from '../../numeric-coerce.js';
import { lowerSemanticType } from '../type-inference/inferred-type.js';
import { slotType } from '../slots.js';
import { valuePointer } from '../value-emit.js';
import { emitECMAScriptStringLiteral } from '../parser/string-emit.js';
import { bytePointer, callClosure, captureSlot, closurePointer, emitClosure, loadCapture, slotName, takeThis } from './closure.js';
import { emitCapturingFunction } from './function-declaration-emit.js';
import { asPointer, call, createClassFunction, defineHidden, emitKey, emitSingletonAccessor, ensureJSObjectRuntime, fromPropertySlot, functionProps, jsObjectPointer, readProperty, toPropertySlot, writeProperty } from './plain-class.js';

/**
 * A class that uses the variables of its function (`capturing`, plugins/statements/local-classes.ts). Each evaluation
 * of the declaration makes a new class, as in JavaScript: a prototype, a statics object and a class value, held by a
 * local named like the class. The constructor and the methods are closures over the function's variables, found on
 * the prototype at run time; they take their receiver from `thisSlot`, their environment being the captured variables.
 * No symbol is named after the class, unlike one that captures nothing (plain-class.ts).
 */

export interface Signature
{
    returnType: LLVMIRType;
    /** without `this` */
    parameters: { name: string; type: LLVMIRType }[];
}

const signatures = new WeakMap<LLVMIRModule, Map<string, Signature>>();

/** the lowered signature of `Class.method` / `Class.constructor` of a capturing class emitted in this module */
export function capturedSignature(context: LLVMCodeGenContext, className: string, member: string): Signature | undefined
{
    return signatures.get(context.module)?.get(`${className}.${member}`);
}

const writable = 2;
const configurable = 4;

const integer = (value: number): LLVMIRValue => ({ kind: 'const-int', value, type: { kind: 'i32' } });

/** the class value of the capturing class `className`, as the scope being emitted sees it */
export function readClassValue(context: LLVMCodeGenContext, walker: LLVMEmitPlugin, className: string, loc: unknown): LLVMIRValue | undefined
{
    const emitted = walker.emit(Object.assign(new ParameterExpression(className), { loc }) as unknown as LocatedASTNode, context, walker);
    return emitted.success && isValue(emitted.output) ? emitted.output : undefined;
}

export function emitCapturedClass(classDecl: Located & ClassDeclaration<LLVMIRType>, semantic: ClassType<any>, context: LLVMCodeGenContext, walker: LLVMEmitPlugin): CompilerResult
{
    const className = classDecl.name;
    const displayName = (classDecl as { sourceName?: string }).sourceName ?? className;
    const typeContext = context.executedPhases.llvmInferType as LLVMTypeInferenceContext;
    let known = signatures.get(context.module);
    if (!known)
        signatures.set(context.module, known = new Map());
    ensureJSObjectRuntime(context);

    // (the binding first: the methods that name the class capture its storage)
    context.registerVariable({ name: className, type: { kind: 'native', native: closurePointer } as NativeType<LLVMIRType>, mutable: false, exported: false });
    const value = createClassFunction(context, className, displayName);
    context.currentBlock!.instructions.push({ kind: 'store', value, ptr: context.variablePointer(className, closurePointer) });

    // the parents: of a base that captures too, what its class value holds now
    const base = semantic.superClass?.kind === 'class' ? semantic.superClass : semantic.superClass?.name ? lookupRegisteredClass(semantic.superClass.name) : undefined;
    const none: LLVMIRValue = { kind: 'const-null', type: jsObjectPointer };
    let parentPrototype: LLVMIRValue = none, parentStatics: LLVMIRValue = none;
    if ((semantic.superClass as { constructorValueBase?: boolean } | undefined)?.constructorValueBase)
    {
        const emitted = walker.emit(classDecl.extends as unknown as LocatedASTNode, context, walker);
        if (!emitted.success || !isValue(emitted.output))
            return emitted.success ? context.reportRecoverableError('The base class did not produce a value', classDecl.loc) : emitted;
        parentPrototype = readProperty(context, functionProps(context, emitted.output), 'prototype', jsObjectPointer);
    }
    else if (base && lookupRegisteredClass(base.name)?.capturing)
    {
        const baseValue = readClassValue(context, walker, base.name, classDecl.loc);
        if (!baseValue)
            return context.reportRecoverableError(`Base class '${base.name}' is not available here`, classDecl.loc);
        parentStatics = functionProps(context, baseValue);
        parentPrototype = readProperty(context, parentStatics, 'prototype', jsObjectPointer);
    }
    else if (base && base.name !== className)
    {
        parentPrototype = emitSingletonAccessor(context, base.name, '__proto');
        parentStatics = emitSingletonAccessor(context, base.name, '__ctor');
    }
    const prototype = call(context, 'JSObject.create', [parentPrototype])!;
    const statics = call(context, 'JSObject.create', [parentStatics])!;
    call(context, 'JSObject.nameClass', [prototype, emitKey(context, displayName)]);

    const lower = (type: unknown): LLVMIRType | undefined =>
    {
        const lowered = lowerSemanticType(type as never, typeContext);
        return lowered?.kind === 'native' ? lowered.native : undefined;
    };
    /** a method or the constructor as a closure that reads `this` */
    const closureOf = (member: { body?: unknown; parameters: unknown[]; loc?: unknown }, memberName: string, returnType: LLVMIRType, isStatic: boolean): { closure: LLVMIRValue } | { failure: CompilerResult } =>
    {
        const parameters: { name: string; type: LLVMIRType; node: object }[] = [];
        for (const parameter of member.parameters as { name?: unknown }[])
        {
            const type = typeContext.scopeMap.get(member as never)?.variables.get(String(parameter.name))?.type;
            if (type?.kind !== 'native')
                return { failure: context.reportRecoverableError(`Unable to determine LLVM types for '${displayName}.${memberName}' parameters`, member.loc as never) };
            parameters.push({ name: String(parameter.name), type: type.native, node: parameter });
        }
        const emitted = emitCapturingFunction(context, walker, {
            body: member.body as Located & BlockStatement,
            loc: member.loc as never,
            parameters,
            returnType,
            ownThis: !isStatic,
            // `super` reads the class value of the base
            ...(base && lookupRegisteredClass(base.name)?.capturing ? { references: [base.name] } : {}),
            ...(isStatic ? {} : {
                declareThis: () =>
                {
                    const receiver = cast(context, takeThis(context), jsObjectPointer);
                    context.registerVariable({ name: 'this', type: { kind: 'native', native: jsObjectPointer } as NativeType<LLVMIRType>, mutable: false, isParameter: true, ssa: (receiver as { name: string }).name, exported: false });
                },
            }),
        });
        if ('failure' in emitted)
            return emitted;
        known!.set(`${className}.${memberName}`, { returnType, parameters: emitted.lifted.parameters.slice(1) });
        const shape = { arity: parameters.length, rest: (member.parameters as { rest?: boolean }[]).some(parameter => !!parameter.rest), usesThis: !isStatic };
        // (the constructor is called by code that does not know its types: native integers arrive boxed)
        const entry = memberName === 'constructor' ? integerEntry(context, emitted.lifted) : emitted.lifted;
        return { closure: emitClosure(context, entry, emitted.slots, false, shape) };
    };

    const construct = closureOf(classDecl.constructor as never, 'constructor', llvmVoidType, false);
    if ('failure' in construct)
        return construct.failure;
    call(context, 'JSObject.classValue', [asPointer(context, value, bytePointer), asPointer(context, construct.closure, bytePointer), statics]);
    call(context, 'JSObject.defineOwn', [statics, emitKey(context, 'prototype'), toPropertySlot(context, prototype), integer(0)]);
    const methodAttributes = integer(writable + configurable);
    call(context, 'JSObject.defineOwn', [prototype, emitKey(context, 'constructor'), toPropertySlot(context, value), methodAttributes]);
    writeProperty(context, statics, 'name', emitECMAScriptStringLiteral(new ConstantExpression(displayName), context), { kind: 'primitive', name: 'string' });
    if (semantic.staticType.kind !== 'object' || !semantic.staticType.properties.has('length'))
        defineHidden(context, statics, 'length', { kind: 'const-float', value: semantic.constructorLength ?? 0, type: { kind: 'double' } });

    const accessorHalves = new Map<string, { closure: LLVMIRValue; signature: Signature }>();
    for (const method of classDecl.methods)
    {
        if (!method.body)
            continue;
        const returnType = lower(method.returnType);
        if (!returnType)
            return context.reportRecoverableError(`Unable to determine LLVM return type for method '${method.name}'`, method.loc);
        const made = closureOf(method as never, method.name, returnType, !!method.static);
        if ('failure' in made)
            return made.failure;
        call(context, 'JSObject.defineOwn', [method.static ? statics : prototype, emitKey(context, method.name), toPropertySlot(context, made.closure), methodAttributes]);
        if (method.name.startsWith('__get_') || method.name.startsWith('__set_'))
            accessorHalves.set(`${method.static ? 'static ' : ''}${method.name}`, { closure: made.closure, signature: known.get(`${className}.${method.name}`)! });
    }

    // (from the methods, not from `semantic.accessors`, which has one entry for a static and an instance `x`; a half not
    // declared here but by a base is found on the base's prototype)
    for (const key of new Set([...accessorHalves.keys()].map(key => key.replace(/__[gs]et_/, ''))))
    {
        const isStatic = key.startsWith('static ');
        const name = isStatic ? key.slice('static '.length) : key;
        const half = (prefix: '__get_' | '__set_'): LLVMIRValue =>
        {
            const found = accessorHalves.get(`${isStatic ? 'static ' : ''}${prefix}${name}`);
            return found ? accessorHalf(context, `${className}.${isStatic ? 'static.' : ''}${prefix}${name}`, prefix === '__get_', found.closure, found.signature) : { kind: 'const-null', type: closurePointer };
        };
        const getter = half('__get_');
        const setter = half('__set_');
        call(context, 'JSObject.defineAccessor', [isStatic ? statics : prototype, emitKey(context, name), getter, setter, integer(configurable)]);
    }

    for (const property of classDecl.properties.filter(property => property.static && property.initializer))
    {
        const emitted = walker.emit(property.initializer as unknown as LocatedASTNode, context, walker);
        if (!emitted.success || !isValue(emitted.output))
            return emitted.success ? context.reportRecoverableError(`Cannot emit initializer of static '${property.name}'`, classDecl.loc) : emitted;
        const type = semantic.staticType.kind === 'object' ? semantic.staticType.properties.get(property.name)?.type : undefined;
        writeProperty(context, statics, property.name, emitted.output, type);
    }
    return context;
}

function cast(context: LLVMCodeGenContext, value: LLVMIRValue, toType: LLVMIRType): LLVMIRValue
{
    const result = context.nextSSA();
    context.currentBlock!.instructions.push({ kind: 'cast', op: 'bitcast', result, value, toType });
    return { kind: 'ssa', name: result, type: toType };
}

type Lifted = { name: string; returnType: LLVMIRType; parameters: { name: string; type: LLVMIRType }[] };

/** `lifted` behind an entry that takes its native integer parameters boxed (absent: -1, what a default test looks for) */
function integerEntry(context: LLVMCodeGenContext, lifted: Lifted): Lifted
{
    const isInteger = (type: LLVMIRType) => type.kind === 'i8' || type.kind === 'i16' || type.kind === 'i32' || type.kind === 'i64';
    if (!lifted.parameters.some(parameter => isInteger(parameter.type)))
        return lifted;
    const name = `${lifted.name}.construct`;
    const parameters = lifted.parameters.map((parameter, i) => ({ name: i ? slotName(i - 1) : '__env', type: i && isInteger(parameter.type) ? valuePointer : parameter.type }));
    const entry: { kind: 'block'; label: string; instructions: LLVMIRInstruction[] } = { kind: 'block', label: `${name}_entry`, instructions: [] };
    context.module.functions.push({ kind: 'function', name, returnType: llvmVoidType, parameters, blocks: [entry], linkage: 'internal' });
    const outer = context.currentBlock;
    context.currentBlock = entry;
    try
    {
        const args: LLVMIRValue[] = parameters.map((parameter, i) =>
        {
            const given: LLVMIRValue = { kind: 'ssa', name: parameter.name, type: parameter.type };
            const wanted = lifted.parameters[i]!.type;
            if (parameter.type === wanted)
                return given;
            const read = call(context, 'JSObject.integerArgument', [given])!;
            return coerceNumeric(read, wanted, context) ?? read;
        });
        entry.instructions.push({ kind: 'call', func: { kind: 'var', name: lifted.name, type: { kind: 'function', returnType: lifted.returnType, parameters: lifted.parameters } }, args, type: lifted.returnType });
        entry.instructions.push({ kind: 'ret' });
    }
    finally
    {
        context.currentBlock = outer;
    }
    return { name, returnType: llvmVoidType, parameters };
}

/** a half of an accessor as the runtime calls it (`PropertyAccessor` in js-object.tsn), its environment the method closure */
function accessorHalf(context: LLVMCodeGenContext, name: string, getter: boolean, method: LLVMIRValue, signature: Signature): LLVMIRValue
{
    const thunkName = `${name}.accessor`;
    const parameters = [{ name: '__env', type: bytePointer }, { name: 'self', type: slotType }, ...(getter ? [] : [{ name: 'value', type: slotType }])];
    const returnType: LLVMIRType = getter ? slotType : llvmVoidType;
    const entry: LLVMIRBasicBlock = { kind: 'block', label: `${context.nextLabel('accessor')}_entry`, instructions: [] };
    context.module.functions.push({ kind: 'function', name: thunkName, returnType, parameters, blocks: [entry], linkage: 'internal' });
    const outer = context.currentBlock;
    context.currentBlock = entry;
    try
    {
        const closure = loadCapture(context, { kind: 'ssa', name: '__env', type: bytePointer }, 0, closurePointer);
        const args = !getter && signature.parameters[0] ? [fromPropertySlot(context, { kind: 'ssa', name: 'value', type: slotType }, signature.parameters[0].type)] : [];
        const result = callClosure(context, closure, signature.returnType, signature.parameters, args, { kind: 'ssa', name: 'self', type: slotType });
        context.currentBlock!.instructions.push(getter
            ? { kind: 'ret', value: result ? toPropertySlot(context, result) : { kind: 'const-null', type: slotType } }
            : { kind: 'ret' });
    }
    finally
    {
        context.currentBlock = outer;
    }
    return emitClosure(context, { name: thunkName, returnType, parameters }, [captureSlot(context, method)], false, { arity: 0, rest: false, explicitThis: true });
}
