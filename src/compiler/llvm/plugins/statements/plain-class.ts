import { propertyKeyFunctionOf } from '../../../runtime-classes.js';
import type { LLVMCodeGenContext } from '../../codeGenContext.js';
import { utf8Bytes } from '../../../../shared/utf8.js';
import { llvmTypesEqual } from '../type-inference/_type-match.js';
import { boxingEnabled, boxValue, callBoxRuntime, callValueFunction, declareValueTypeIfUsed, dynamicMembersEnabled, ensureValueType, isValuePointer, valuePointer } from '../value-emit.js';
import { slotType, cast } from '../slots.js';
import { f64Type, i32Type, i64Type, i8Type, llvmVoidType, type LLVMIRBasicBlock, type LLVMIRFunction, type LLVMIRModule, type LLVMIRStructType, type LLVMIRType, type LLVMIRValue } from '../../../../llvm-adapter/llvm-ir-ast.js';
import type { ClassType, Type } from '../../../semantic/plugins/type-inference/_types.js';
import { lookupRegisteredClass } from '../../../semantic/plugins/type-inference/_inheritance.js';
import { coerceNumeric } from '../../numeric-coerce.js';
import { concreteForSlot, convertArgument, convertResult, isSlotType } from '../erasure.js';
import { ensureArrayType } from '../parser/array-emit.js';
import { ensureFunctionDeclared } from './vtable.js';
import { emitECMAScriptStringLiteral } from '../parser/string-emit.js';
import { ConstantExpression } from '../../../../parser/expressions/constant-expression.js';
import { callClosure, closurePointer, emitClosure, emitFunctionValue, emitMethodClosure, slotName } from './closure.js';
import { emitECMAScriptStringToCString } from '../operators/ecmascript-string-cstring.js';
import { readCallee } from './callee-emit.js';
import type { LLVMTypeInferenceContext } from '../../emit-plugin.js';
import { aliasNamed, getActiveSemanticVariableType, getSemanticType, resolveLLVMTypeReference } from '../type-inference/inferred-type.js';
import { isBytePointer, isPointer } from '../../../../llvm-adapter/llvm-ir-ast.js';

/**
 * Plain (non-native) classes are ECMAScript objects: every instance is a `JSObject`
 * (`ecmascript-base/js-object.tsn`) with a prototype chain and a property table.
 *
 * Per class `Foo` the module defines:
 *   @Foo.prototype / Foo.__proto()  lazily created prototype object (methods; proto = base class prototype)
 *   @Foo.ctor      / Foo.__ctor()   lazily created constructor object (static properties)
 *   Foo.constructor(this, ...)      the constructor body
 *   Foo.method(this, ...)           each method (also the `__get_x` / `__set_x` accessor halves)
 * Instances are `JSObject.create(Foo.__proto())`. Property reads go through the chain at run time;
 * values are stored as pointer-sized slots and converted to / from the static type at each access.
 */

export const jsObjectStruct = { kind: 'struct' as const, name: 'class.JSObject', fields: new Map<string, LLVMIRType>() };
export const jsObjectPointer: LLVMIRType = { kind: 'ptr', to: jsObjectStruct };
const bytePointer: LLVMIRType = { kind: 'ptr', to: i8Type };

export function isPlainClass(cls: ClassType<any> | undefined): cls is ClassType<any>
{
    return cls?.native === false;
}

/** The `JSObject` runtime is usable in this module: its struct and entry points are declared. */
export function ensureJSObjectRuntime(context: LLVMCodeGenContext): void
{
    if (!context.module.globals.some(global => global.name === 'class.JSObject'))
    {
        for (const module of context.options.compiledModules?.values() ?? [])
        {
            const struct = (module.output?.ir as LLVMIRModule | undefined)?.globals.find(global => global.name === 'class.JSObject' && global.type.kind === 'struct');
            if (struct)
            {
                context.module.globals.push(struct);
                break;
            }
        }
    }
    ensureArrayType(context);
    context.registerClassFields('JSObject', ['header', 'proto', 'keys', 'slots', 'count', 'className'].map(name => ({ name, type: i32Type })));
    for (const name of ['create', 'get', 'set', 'getCached', 'setCached', 'instanceOf', 'functionProps', 'nameClass', 'defineOwn', 'defineAccessor'])
        ensureFunctionDeclared(context, `JSObject.${name}`);
}

const keyGlobals = new WeakMap<LLVMIRModule, Map<string, string>>();

/** `"name"` as a C string constant (one global per distinct name per module, so equal names share a pointer) */
export function emitKey(context: LLVMCodeGenContext, name: string): LLVMIRValue
{
    let names = keyGlobals.get(context.module);
    if (!names)
        keyGlobals.set(context.module, names = new Map());
    const text = `${name}\0`;
    const arrayType = { kind: 'array' as const, elementType: i8Type, count: utf8Bytes(text).length };
    let globalName = names.get(name);
    if (!globalName)
    {
        globalName = `jskey_${names.size}`;
        names.set(name, globalName);
        context.module.globals.push({ kind: 'global', name: globalName, type: arrayType, value: { kind: 'const-string', value: text, type: arrayType }, isConst: true, linkage: 'internal' });
    }
    const result = context.nextSSA();
    context.currentBlock!.instructions.push({
        kind: 'gep', result, type: arrayType,
        ptr: { kind: 'var', name: `@${globalName}`, type: { kind: 'ptr', to: arrayType } },
        indices: [{ kind: 'const-int', value: 0, type: i32Type }, { kind: 'const-int', value: 0, type: i32Type }],
    });
    return { kind: 'ssa', name: result, type: bytePointer };
}

const cacheGlobals = new WeakMap<LLVMIRModule, number>();

/**
 * A block of 32 zeroed bytes private to one place of the program that reads or writes a property by a fixed name: what the runtime
 * (`JSObject.getCached` / `setCached`) remembers there about the shapes it saw. A pointer to it, as a `ptr`.
 */
export function emitSiteCache(context: LLVMCodeGenContext): LLVMIRValue
{
    const count = cacheGlobals.get(context.module) ?? 0;
    cacheGlobals.set(context.module, count + 1);
    const globalName = `jscache_${count}`;
    const arrayType = { kind: 'array' as const, elementType: i64Type, count: 4 };
    context.module.globals.push({ kind: 'global', name: globalName, type: arrayType, linkage: 'internal' });
    const result = context.nextSSA();
    context.currentBlock!.instructions.push({
        kind: 'gep', result, type: arrayType,
        ptr: { kind: 'var', name: `@${globalName}`, type: { kind: 'ptr', to: arrayType } },
        indices: [{ kind: 'const-int', value: 0, type: i32Type }, { kind: 'const-int', value: 0, type: i32Type }],
    });
    return { kind: 'ssa', name: result, type: { kind: 'ptr', to: i64Type } };
}

export function call(context: LLVMCodeGenContext, name: string, args: LLVMIRValue[], returnType?: LLVMIRType): LLVMIRValue | undefined
{
    let fn = ensureFunctionDeclared(context, name);
    if (!fn && name.startsWith('JSObject.'))
    {
        ensureJSObjectRuntime(context);
        fn = ensureFunctionDeclared(context, name);
        if (!fn)
            throw new Error(`The JSObject runtime is not available in ${context.options.source} (${name})`);
    }
    const type = fn?.returnType ?? returnType ?? llvmVoidType;
    const result = type.kind === 'void' ? undefined : context.nextSSA();
    context.currentBlock!.instructions.push({
        kind: 'call', ...(result ? { result } : {}),
        func: { kind: 'var', name, type: { kind: 'function', returnType: type, parameters: fn?.parameters ?? args.map((arg, i) => ({ name: `arg${i}`, type: arg.type })) } },
        args, type,
    });
    return result ? { kind: 'ssa', name: result, type } : undefined;
}

export function asPointer(context: LLVMCodeGenContext, value: LLVMIRValue, target: LLVMIRType): LLVMIRValue
{
    if (isPointer(value.type) && isPointer(target) && llvmTypesEqual(value.type, target))
        return value;
    const result = context.nextSSA();
    context.currentBlock!.instructions.push({ kind: 'cast', op: 'bitcast', result, value, toType: target });
    return { kind: 'ssa', name: result, type: target };
}

/** is `node` a function value (a closure)? Its properties live in a bag created on demand. */
export function isFunctionValue(context: LLVMCodeGenContext, node: unknown): boolean
{
    const type = context.getType(node as never) as { kind?: string; native?: { kind?: string; to?: { kind?: string; name?: string } } } | undefined;
    // the inference lowers a function type to the closure pointer
    const asPointer = (type as { kind?: string; to?: { kind?: string; name?: string } } | undefined);
    if (asPointer?.kind === 'ptr' && asPointer.to?.kind === 'struct' && asPointer.to.name === 'class.Closure')
        return true;
    return type?.kind === 'function' || type?.kind === 'native' && type.native?.kind === 'ptr' && type.native.to?.kind === 'struct' && type.native.to.name === 'class.Closure';
}

/** the property bag (a `JSObject`) of a function value */
export function functionProps(context: LLVMCodeGenContext, closure: LLVMIRValue): LLVMIRValue
{
    return call(context, 'JSObject.functionProps', [asPointer(context, closure, bytePointer)], jsObjectPointer)!;
}


/**
 * Where the fields an inline cache check reads are, taken from the runtime's own structs (js-object.tsn: `JSObject`, `PropertyCache`, and
 * the array `slots` is): their fields by name, so the layout lives in one place. Undefined while those structs are not compiled yet (the
 * runtime modules themselves, before js-object.tsn): such a site only calls the runtime.
 */
interface CacheLayout
{
    object: LLVMIRStructType;
    cache: LLVMIRStructType;
    array: LLVMIRStructType;
    field: (struct: LLVMIRStructType, name: string) => number;
    /** how many values a `JSObject` holds in itself: its fields `slot0`, `slot1` ... */
    inlineSlots: number;
}

/** the struct `name` of a runtime module, declared in this module (undefined when no compiled module has it) */
function runtimeStruct(context: LLVMCodeGenContext, name: string): LLVMIRStructType | undefined
{
    const own = context.module.globals.find(global => global.name === name && global.type.kind === 'struct');
    if (own)
        return own.type as LLVMIRStructType;
    for (const module of context.options.compiledModules?.values() ?? [])
    {
        const found = (module.output?.ir as LLVMIRModule | undefined)?.globals.find(global => global.name === name && global.type.kind === 'struct');
        if (found)
        {
            context.module.globals.push(found);
            return found.type as LLVMIRStructType;
        }
    }
    return undefined;
}

const epochGlobal = 'jsObjectPrototypeEpoch';

function cacheLayout(context: LLVMCodeGenContext): CacheLayout | undefined
{
    const object = runtimeStruct(context, 'class.JSObject');
    const cache = runtimeStruct(context, 'class.PropertyCache');
    const slots = object?.fields.get('slots');
    const array = slots?.kind === 'ptr' && slots.to.kind === 'struct' ? runtimeStruct(context, slots.to.name) ?? slots.to : undefined;
    if (!object || !cache || !array || !object.fields.has('shape') || !object.fields.has('slot0') || !array.fields.has('data'))
        return undefined;
    for (const name of ['shape', 'holder', 'kind', 'index', 'epoch'])
        if (!cache.fields.has(name))
            return undefined;
    // the prototype epoch: defined by js-object.tsn, read here (a module that defines it uses its own)
    const epoch = context.module.globals.find(global => global.name === epochGlobal);
    if (!epoch)
        context.module.globals.push({ kind: 'global', name: epochGlobal, type: i32Type, external: true } as never);
    let inlineSlots = 0;
    while (object.fields.has(`slot${inlineSlots}`))
        inlineSlots++;
    return { object, cache, array, inlineSlots, field: (struct, name) => [...struct.fields.keys()].indexOf(name) };
}

/** a pointer to field `name` of the struct `pointer` points to */
function fieldAddress(context: LLVMCodeGenContext, layout: CacheLayout, struct: LLVMIRStructType, pointer: LLVMIRValue, name: string): LLVMIRValue
{
    const result = context.nextSSA();
    context.currentBlock!.instructions.push({
        kind: 'gep', result, type: struct, ptr: pointer,
        indices: [{ kind: 'const-int', value: 0, type: i32Type }, { kind: 'const-int', value: layout.field(struct, name), type: i32Type }],
    });
    return { kind: 'ssa', name: result, type: { kind: 'ptr', to: struct.fields.get(name)! } };
}

function load(context: LLVMCodeGenContext, pointer: LLVMIRValue): LLVMIRValue
{
    const type = (pointer.type as { to: LLVMIRType }).to;
    const result = context.nextSSA();
    context.currentBlock!.instructions.push({ kind: 'load', result, type, ptr: pointer });
    return { kind: 'ssa', name: result, type };
}

function compare(context: LLVMCodeGenContext, cond: 'eq' | 'ult', left: LLVMIRValue, right: LLVMIRValue): LLVMIRValue
{
    const result = context.nextSSA();
    context.currentBlock!.instructions.push({ kind: 'icmp', result, type: left.type, cond, left, right });
    return { kind: 'ssa', name: result, type: { kind: 'i1' } };
}

function both(context: LLVMCodeGenContext, op: 'and' | 'or', left: LLVMIRValue, right: LLVMIRValue): LLVMIRValue
{
    const result = context.nextSSA();
    context.currentBlock!.instructions.push({ kind: 'binop', op, result, type: { kind: 'i1' }, left, right });
    return { kind: 'ssa', name: result, type: { kind: 'i1' } };
}

const constant = (value: number): LLVMIRValue => ({ kind: 'const-int', value, type: i32Type });

/**
 * The address of slot `index` of `object` (a `JSObject` pointer): one of the inline fields `slot0` ... (laid out one after the other, so
 * indexed from `slot0`), or an element of `slots` past them. Leaves the current block at a join label.
 */
function slotAddress(context: LLVMCodeGenContext, layout: CacheLayout, object: LLVMIRValue, index: LLVMIRValue): LLVMIRValue
{
    const instructions = () => context.currentBlock!.instructions;
    const address = context.nextSSA();
    const slotPointer: LLVMIRType = { kind: 'ptr', to: slotType };
    instructions().push({ kind: 'alloca', result: address, type: slotPointer });
    const cell: LLVMIRValue = { kind: 'ssa', name: address, type: { kind: 'ptr', to: slotPointer } };
    const inlineLabel = context.nextLabel('slot_inline'), outLabel = context.nextLabel('slot_out'), joinLabel = context.nextLabel('slot_join');
    instructions().push({ kind: 'condbr', condition: compare(context, 'ult', index, constant(layout.inlineSlots)), thenLabel: inlineLabel, elseLabel: outLabel });

    instructions().push({ kind: 'label', text: inlineLabel });
    const first = cast(context, 'bitcast', fieldAddress(context, layout, layout.object, object, 'slot0'), slotPointer);
    const inlineAddress = context.nextSSA();
    instructions().push({ kind: 'gep', result: inlineAddress, type: slotType, ptr: first, indices: [index] });
    instructions().push({ kind: 'store', value: { kind: 'ssa', name: inlineAddress, type: slotPointer }, ptr: cell }, { kind: 'br', label: joinLabel });

    instructions().push({ kind: 'label', text: outLabel });
    const slots = load(context, fieldAddress(context, layout, layout.object, object, 'slots'));
    const data = cast(context, 'bitcast', load(context, fieldAddress(context, layout, layout.array, cast(context, 'bitcast', slots, { kind: 'ptr', to: layout.array }), 'data')), slotPointer);
    const past = context.nextSSA();
    instructions().push({ kind: 'binop', op: 'sub', result: past, type: i32Type, left: index, right: constant(layout.inlineSlots) });
    const outAddress = context.nextSSA();
    instructions().push({ kind: 'gep', result: outAddress, type: slotType, ptr: data, indices: [{ kind: 'ssa', name: past, type: i32Type }] });
    instructions().push({ kind: 'store', value: { kind: 'ssa', name: outAddress, type: slotPointer }, ptr: cell }, { kind: 'br', label: joinLabel });

    instructions().push({ kind: 'label', text: joinLabel });
    return load(context, cell);
}

/**
 * `object.name` through the site's cache, with the hits the runtime would find checked here: the object has the shape the site saw, and the
 * property was a data property of that shape (kind 1) or one inherited from `holder` while no prototype changed since (kind 2). Anything
 * else (a miss, an accessor, a missing property) calls `JSObject.getCached`, which also fills the cache.
 */
function emitCachedRead(context: LLVMCodeGenContext, layout: CacheLayout, receiver: LLVMIRValue, name: string): LLVMIRValue
{
    const instructions = () => context.currentBlock!.instructions;
    const site = emitSiteCache(context);
    const cache = cast(context, 'bitcast', site, { kind: 'ptr', to: layout.cache });
    const result = context.nextSSA();
    instructions().push({ kind: 'alloca', result, type: slotType });
    const cell: LLVMIRValue = { kind: 'ssa', name: result, type: { kind: 'ptr', to: slotType } };

    const shape = cast(context, 'bitcast', load(context, fieldAddress(context, layout, layout.object, receiver, 'shape')), bytePointer);
    const seen = cast(context, 'bitcast', load(context, fieldAddress(context, layout, layout.cache, cache, 'shape')), bytePointer);
    const kind = load(context, fieldAddress(context, layout, layout.cache, cache, 'kind'));
    const own = compare(context, 'eq', kind, constant(1));
    const epoch = load(context, { kind: 'var', name: epochGlobal, type: { kind: 'ptr', to: i32Type } });
    const inherited = both(context, 'and', compare(context, 'eq', kind, constant(2)), compare(context, 'eq', load(context, fieldAddress(context, layout, layout.cache, cache, 'epoch')), epoch));
    const hit = both(context, 'and', compare(context, 'eq', shape, seen), both(context, 'or', own, inherited));
    const hitLabel = context.nextLabel('cache_hit'), missLabel = context.nextLabel('cache_miss'), doneLabel = context.nextLabel('cache_done');
    instructions().push({ kind: 'condbr', condition: hit, thenLabel: hitLabel, elseLabel: missLabel });

    instructions().push({ kind: 'label', text: hitLabel });
    const holder = cast(context, 'bitcast', load(context, fieldAddress(context, layout, layout.cache, cache, 'holder')), receiver.type);
    const owner = context.nextSSA();
    instructions().push({ kind: 'select', result: owner, condition: own, trueValue: receiver, falseValue: holder, type: receiver.type });
    const index = load(context, fieldAddress(context, layout, layout.cache, cache, 'index'));
    const address = slotAddress(context, layout, { kind: 'ssa', name: owner, type: receiver.type }, index);
    instructions().push({ kind: 'store', value: load(context, address), ptr: cell }, { kind: 'br', label: doneLabel });

    instructions().push({ kind: 'label', text: missLabel });
    const slot = call(context, 'JSObject.getCached', [receiver, emitKey(context, name), asPointer(context, site, bytePointer)])!;
    instructions().push({ kind: 'store', value: cast(context, 'bitcast', slot, slotType), ptr: cell }, { kind: 'br', label: doneLabel });

    instructions().push({ kind: 'label', text: doneLabel });
    return load(context, cell);
}

/**
 * `object.name = value` through the site's cache: a write to a writable data property of the shape the site saw (kind 1) is stored here;
 * anything else (adding the name, a setter, a refusal) calls `JSObject.setCached`.
 */
function emitCachedWrite(context: LLVMCodeGenContext, layout: CacheLayout, receiver: LLVMIRValue, name: string, value: LLVMIRValue): void
{
    const instructions = () => context.currentBlock!.instructions;
    const site = emitSiteCache(context);
    const cache = cast(context, 'bitcast', site, { kind: 'ptr', to: layout.cache });
    const shape = cast(context, 'bitcast', load(context, fieldAddress(context, layout, layout.object, receiver, 'shape')), bytePointer);
    const seen = cast(context, 'bitcast', load(context, fieldAddress(context, layout, layout.cache, cache, 'shape')), bytePointer);
    const kind = load(context, fieldAddress(context, layout, layout.cache, cache, 'kind'));
    const hit = both(context, 'and', compare(context, 'eq', shape, seen), compare(context, 'eq', kind, constant(1)));
    const hitLabel = context.nextLabel('cache_hit'), missLabel = context.nextLabel('cache_miss'), doneLabel = context.nextLabel('cache_done');
    instructions().push({ kind: 'condbr', condition: hit, thenLabel: hitLabel, elseLabel: missLabel });

    instructions().push({ kind: 'label', text: hitLabel });
    const index = load(context, fieldAddress(context, layout, layout.cache, cache, 'index'));
    const address = slotAddress(context, layout, receiver, index);
    instructions().push({ kind: 'store', value: cast(context, 'bitcast', value, slotType), ptr: address }, { kind: 'br', label: doneLabel });

    instructions().push({ kind: 'label', text: missLabel });
    call(context, 'JSObject.setCached', [receiver, emitKey(context, name), value, asPointer(context, site, bytePointer)]);
    instructions().push({ kind: 'br', label: doneLabel });

    instructions().push({ kind: 'label', text: doneLabel });
}

/** `object.name` on a plain class instance: a chain lookup, converted to the static type */
export function readProperty(context: LLVMCodeGenContext, object: LLVMIRValue, name: string, expected: LLVMIRType): LLVMIRValue
{
    const receiver = asPointer(context, object, jsObjectPointer);
    // (`JSObject` itself, and the modules it needs to compile first, cannot see its cached entry points yet: they read through the plain one)
    ensureJSObjectRuntime(context);
    if (!ensureFunctionDeclared(context, 'JSObject.getCached'))
        return fromPropertySlot(context, call(context, 'JSObject.get', [receiver, emitKey(context, name)])!, expected);
    const layout = cacheLayout(context);
    const slot = layout
        ? emitCachedRead(context, layout, receiver, name)
        : call(context, 'JSObject.getCached', [receiver, emitKey(context, name), asPointer(context, emitSiteCache(context), bytePointer)])!;
    return fromPropertySlot(context, slot, expected);
}

/** `object[key]` with a runtime key (`key` is a C string pointer) */
export function readPropertyByKey(context: LLVMCodeGenContext, object: LLVMIRValue, key: LLVMIRValue, expected: LLVMIRType): LLVMIRValue
{
    const slot = call(context, 'JSObject.get', [asPointer(context, object, jsObjectPointer), key])!;
    return fromPropertySlot(context, slot, expected);
}

/**
 * A property slot always holds a boxed value (`value.tsn`), whatever type it was written with: an `any` reader takes it as is,
 * a typed reader unboxes it. So the representation never depends on who reads.
 */
export function fromPropertySlot(context: LLVMCodeGenContext, slot: LLVMIRValue, expected: LLVMIRType): LLVMIRValue
{
    if (!boxingEnabled(context))
        return convertResult(context, slot, expected);
    ensureValueType(context);
    const boxed = cast(context, 'bitcast', slot, valuePointer);
    return isValuePointer(expected) ? boxed : convertResult(context, boxed, expected);
}

/** `value` as the contents of a property slot: boxed */
export function toPropertySlot(context: LLVMCodeGenContext, value: LLVMIRValue): LLVMIRValue
{
    const boxed = boxingEnabled(context) ? boxValue(context, value) : undefined;
    return boxed ? cast(context, 'bitcast', boxed, slotType) : convertArgument(context, value, slotType);
}

/** a value typed `object` / `unknown` that is a plain object: a tagged box is unboxed, a raw pointer reinterpreted; undefined for anything else */
export function asPlainObject(context: LLVMCodeGenContext, value: LLVMIRValue): LLVMIRValue | undefined
{
    const type = value.type;
    if (type.kind === 'ptr' && type.to.kind === 'struct' && type.to.name === 'class.JSObject')
        return value;
    if (isBytePointer(type) || type.kind === 'ptr' && type.to.kind === 'struct' && type.to.name === 'class.Value')
        return convertResult(context, value, jsObjectPointer);
    return undefined;
}

/** `key in object` on a plain object (`key` is a C string pointer): the property is on the object or its prototype chain */
export function emitHasProperty(context: LLVMCodeGenContext, object: LLVMIRValue, key: LLVMIRValue): LLVMIRValue
{
    return call(context, 'JSObject.has', [asPointer(context, object, jsObjectPointer), key])!;
}

/** `delete object[key]` on a plain object (`key` is a C string pointer) */
export function emitDeleteProperty(context: LLVMCodeGenContext, object: LLVMIRValue, key: LLVMIRValue): LLVMIRValue
{
    return call(context, 'JSObject.remove', [asPointer(context, object, jsObjectPointer), key])!;
}

/** `object[key] = value` with a runtime key (`key` is a C string pointer) */
export function writePropertyByKey(context: LLVMCodeGenContext, object: LLVMIRValue, key: LLVMIRValue, value: LLVMIRValue, semantic: Type<any> | undefined): void
{
    call(context, 'JSObject.set', [asPointer(context, object, jsObjectPointer), key, slotValueOf(context, value, semantic)]);
}

/** a value going into a property slot: the `undefined` literal is the null slot (an integer -1 would read back as a pointer) */
export function slotValueOf(context: LLVMCodeGenContext, value: LLVMIRValue, semantic: Type<any> | undefined): LLVMIRValue
{
    if ((value as { undefinedLiteral?: boolean }).undefinedLiteral && !(value as { nullLiteral?: boolean }).nullLiteral)
        return { kind: 'const-null', type: slotType };
    return toPropertySlot(context, concreteForSlot(context, value, semantic));
}

/** the C string of a runtime string value used as a property key */
export function emitDynamicKey(context: LLVMCodeGenContext, key: LLVMIRValue): LLVMIRValue
{
    if (isBytePointer(key.type))
        return key;
    const text: LLVMIRType = { kind: 'ptr', to: { kind: 'struct', name: 'class.ECMAScriptString', fields: new Map() } };
    // ToPropertyKey: a symbol is its own key (`Value.propertyKeyText` / `Symbol.keyText`), anything else its text (`0 in o`)
    if (isValuePointer(key.type) || key.type.kind !== 'ptr' && boxingEnabled(context))
        key = callValueFunction(context, 'propertyKeyText', [boxValue(context, key)!], text);
    else if (key.type.kind === 'ptr' && key.type.to.kind === 'struct' && propertyKeyFunctionOf(String(key.type.to.name)))
    {
        const keyText = ensureFunctionDeclared(context, propertyKeyFunctionOf(String(key.type.to.name))!);
        if (keyText)
        {
            const result = context.nextSSA();
            context.currentBlock!.instructions.push({ kind: 'call', result, func: { kind: 'var', name: keyText.name, type: { kind: 'function', returnType: keyText.returnType, parameters: keyText.parameters } }, args: [key], type: keyText.returnType });
            key = { kind: 'ssa', name: result, type: keyText.returnType };
        }
    }
    ensureJSObjectRuntime(context);
    // (the runtime keeps the copy of a name, so that the same text is the same pointer: its caches compare pointers)
    const copy = ensureFunctionDeclared(context, 'JSObject.keyCopy')
        ? (data: LLVMIRValue, length: LLVMIRValue) => call(context, 'JSObject.keyCopy', [data, length], bytePointer)!
        : undefined;
    const converted = emitECMAScriptStringToCString(key, context, key.kind === 'var', copy);
    if ('error' in converted)
        throw new Error(converted.error);
    return converted;
}

/**
 * The object a write of `key` to `receiver` goes into. A tagged value may hold anything: the runtime says which object takes the write
 * (a plain object itself, a function's property bag), and refuses the others
 */
export function emitWriteTarget(context: LLVMCodeGenContext, receiver: LLVMIRValue, key: () => LLVMIRValue, deleting: boolean = false): LLVMIRValue
{
    if (receiver.type.kind === 'ptr' && receiver.type.to.kind === 'struct' && receiver.type.to.name === 'class.Value' && dynamicMembersEnabled(context))
        return callBoxRuntime(context, deleting ? 'AnyMembers.deleteTarget' : 'AnyMembers.writeTarget', [receiver, key()], jsObjectPointer);
    return asPlainObject(context, receiver) ?? receiver;
}

/** `object.name = value` on a plain class instance: defines / overwrites the own property */
export function writeProperty(context: LLVMCodeGenContext, object: LLVMIRValue, name: string, value: LLVMIRValue, semantic: Type<any> | undefined): void
{
    const receiver = asPointer(context, object, jsObjectPointer);
    ensureJSObjectRuntime(context);
    const layout = ensureFunctionDeclared(context, 'JSObject.setCached') ? cacheLayout(context) : undefined;
    if (layout)
        emitCachedWrite(context, layout, receiver, name, slotValueOf(context, value, semantic));
    else if (ensureFunctionDeclared(context, 'JSObject.setCached'))
        call(context, 'JSObject.setCached', [receiver, emitKey(context, name), slotValueOf(context, value, semantic), asPointer(context, emitSiteCache(context), bytePointer)]);
    else
        call(context, 'JSObject.set', [receiver, emitKey(context, name), slotValueOf(context, value, semantic)]);
}

/**
 * `receiver.name(args)`: the callable stored under `name` on the object or its prototype chain is a closure; a method closure takes the receiver as
 * `this`, a function stored in a property (object literal) keeps its own environment (see `callClosure`). `parameters` exclude `this`.
 */
export function callMethod(context: LLVMCodeGenContext, receiver: LLVMIRValue, name: string, returnType: LLVMIRType, parameters: { name: string; type: LLVMIRType }[], args: LLVMIRValue[]): LLVMIRValue | undefined
{
    const closure = readCallee(context, receiver, name);
    return callClosure(context, closure, returnType, parameters, args, asPointer(context, receiver, jsObjectPointer));
}

type Singleton = '__proto' | '__ctor' | '__value';

/** the global that keeps each lazily created object of a class */
// (a dot in the last one: no member of a class can have that name)
const singletonGlobals: Record<Singleton, string> = { __proto: 'prototype', __ctor: 'ctor', __value: 'value.class' };

/** the prototype and the statics are objects, the class itself is a function value */
const singletonType = (which: Singleton): LLVMIRType => which === '__value' ? closurePointer : jsObjectPointer;

/** `Foo.__proto()` / `Foo.__ctor()` / `Foo.__value()` (declared when the class lives in another module) */
export function emitSingletonAccessor(context: LLVMCodeGenContext, className: string, which: Singleton): LLVMIRValue
{
    const type = singletonType(which);
    const name = `${className}.${which}`;
    if (!ensureFunctionDeclared(context, name))
        context.module.functions.unshift({ kind: 'function', name, returnType: type, parameters: [], blocks: [], linkage: 'external' });
    return call(context, name, [], type)!;
}

/** `value instanceof Foo` (false for null) */
export function emitInstanceOf(context: LLVMCodeGenContext, value: LLVMIRValue, className: string): LLVMIRValue
{
    ensureJSObjectRuntime(context);
    const prototype = emitSingletonAccessor(context, className, '__proto');
    return call(context, 'JSObject.instanceOf', [asPointer(context, value, jsObjectPointer), prototype])!;
}

/** `value instanceof target`, where `target` is a value: a TypeError when it is no function */
export function emitInstanceOfValue(context: LLVMCodeGenContext, value: LLVMIRValue, target: LLVMIRValue, name: string): LLVMIRValue
{
    ensureJSObjectRuntime(context);
    const held = isValuePointer(target.type) ? callBoxRuntime(context, 'AnyMembers.callable', [target, emitKey(context, name)], bytePointer) : target;
    return call(context, 'JSObject.instanceOfValue', [toPropertySlot(context, value), asPointer(context, held, bytePointer), emitKey(context, 'prototype')])!;
}

/** `new Foo(...)`: a fresh object whose prototype is `Foo.prototype` (the constructor is called by the caller) */
export function emitNewObject(context: LLVMCodeGenContext, className: string): LLVMIRValue
{
    ensureJSObjectRuntime(context);
    const prototype = emitSingletonAccessor(context, className, '__proto');
    return call(context, 'JSObject.create', [prototype])!;
}

/**
 * Defines `Foo.__proto()` and `Foo.__ctor()`: lazily created, so no module initialisation order is needed.
 * `fill` runs once inside the creating branch with the new object, to store methods / static properties.
 */
function defineSingleton(
    context: LLVMCodeGenContext,
    className: string,
    which: Singleton,
    create: () => LLVMIRValue,
    fill: (object: LLVMIRValue) => void,
): void
{
    const type = singletonType(which);
    const globalName = `${className}.${singletonGlobals[which]}`;
    context.module.globals.push({ kind: 'global', name: globalName, type, value: { kind: 'const-null', type } } as never);
    const name = `${className}.${which}`;
    const entry: LLVMIRBasicBlock = { kind: 'block', label: `${name}_entry`, instructions: [] };
    const init: LLVMIRBasicBlock = { kind: 'block', label: context.nextLabel(`${which}_init`), instructions: [] };
    const done: LLVMIRBasicBlock = { kind: 'block', label: context.nextLabel(`${which}_done`), instructions: [] };
    const fn: LLVMIRFunction = { kind: 'function', name, returnType: type, parameters: [], blocks: [entry, init, done] };
    const earlier = context.module.functions.findIndex(func => func.name === name);
    if (earlier >= 0)
        context.module.functions[earlier] = fn;
    else
    {
        declareValueTypeIfUsed(context, fn);
        context.module.functions.push(fn);
    }

    const slot: LLVMIRValue = { kind: 'var', name: globalName, type: { kind: 'ptr', to: type } };
    const outer = context.currentBlock;
    try
    {
        context.currentBlock = entry;
        const current = context.nextSSA();
        entry.instructions.push({ kind: 'load', result: current, type, ptr: slot });
        const exists = context.nextSSA();
        entry.instructions.push({ kind: 'icmp', result: exists, type, cond: 'ne', left: { kind: 'ssa', name: current, type }, right: { kind: 'const-null', type } });
        entry.instructions.push({ kind: 'condbr', condition: { kind: 'ssa', name: exists, type: { kind: 'i1' } }, thenLabel: done.label, elseLabel: init.label });

        context.currentBlock = init;
        const object = create();
        init.instructions.push({ kind: 'store', value: object, ptr: slot });
        fill(object);
        context.currentBlock!.instructions.push({ kind: 'br', label: done.label });

        context.currentBlock = done;
        const result = context.nextSSA();
        done.instructions.push({ kind: 'load', result, type, ptr: slot });
        done.instructions.push({ kind: 'ret', value: { kind: 'ssa', name: result, type } });
    }
    finally
    {
        context.currentBlock = outer;
    }
}

/** the object `which` of the class `className`: its prototype is that of the base class */
function createClassObject(context: LLVMCodeGenContext, className: string, which: '__proto' | '__ctor', base: ClassType<any> | undefined, baseConstructor?: () => LLVMIRValue | undefined): LLVMIRValue
{
    // `extends f(..)`: the parent prototype is the `prototype` of the constructor function the call returns
    const constructorFunction = which === '__proto' ? baseConstructor?.() : undefined;
    const parent: LLVMIRValue = constructorFunction
        ? readProperty(context, functionProps(context, constructorFunction), 'prototype', jsObjectPointer)
        : base && !(base.name === className) && !(base as { constructorValueBase?: boolean }).constructorValueBase
            ? emitSingletonAccessor(context, base.name, which)
            : { kind: 'const-null', type: jsObjectPointer };
    return call(context, 'JSObject.create', [parent])!;
}

/** the function value of a class: called without `new`, it only throws */
export function createClassFunction(context: LLVMCodeGenContext, className: string, displayName = className): LLVMIRValue
{
    const name = `${className}.value.call`;
    const parameters = [{ name: '__env', type: bytePointer }];
    const entry: LLVMIRBasicBlock = { kind: 'block', label: `${name}_entry`, instructions: [] };
    context.module.functions.push({ kind: 'function', name, returnType: llvmVoidType, parameters, blocks: [entry], linkage: 'internal' });
    const outer = context.currentBlock;
    context.currentBlock = entry;
    try
    {
        const message = `Class constructor ${displayName} cannot be invoked without 'new'`;
        call(context, 'JSObject.classCalled', [emitECMAScriptStringLiteral(new ConstantExpression(message), context)]);
        context.currentBlock!.instructions.push({ kind: 'ret' });
    }
    finally
    {
        context.currentBlock = outer;
    }
    return emitClosure(context, { name, returnType: llvmVoidType, parameters }, [], false, { arity: 0, rest: false });
}

/**
 * What `new` calls for a class value: the constructor, as a method of the object being made. Its arguments come from code
 * that does not know their types, so a native integer arrives boxed and is converted here (absent: -1, what the
 * constructor's default test looks for).
 */
function createConstructClosure(context: LLVMCodeGenContext, className: string, rest: boolean): LLVMIRValue
{
    const target = context.module.functions.find(func => func.name === `${className}.constructor`);
    const name = `${className}.construct`;
    const parameters = (target?.parameters ?? [{ name: 'this', type: jsObjectPointer }])
        .map((parameter, i) => ({ name: i ? slotName(i - 1) : 'this', type: i && isNativeInteger(parameter.type) ? valuePointer : parameter.type }));
    if (!context.module.functions.some(func => func.name === name))
    {
        const entry = { kind: 'block' as const, label: `${name}_entry`, instructions: [] as import('../../../../llvm-adapter/llvm-ir-ast.js').LLVMIRInstruction[] };
        context.module.functions.push({ kind: 'function', name, returnType: llvmVoidType, parameters, blocks: [entry], linkage: 'internal' });
        const outer = context.currentBlock;
        context.currentBlock = entry;
        try
        {
            if (target)
            {
                const args: LLVMIRValue[] = parameters.map((parameter, i) =>
                {
                    const given: LLVMIRValue = { kind: 'ssa', name: parameter.name, type: parameter.type };
                    const wanted = target.parameters[i]!.type;
                    if (parameter.type === wanted)
                        return given;
                    const read = call(context, 'JSObject.integerArgument', [given])!;
                    return coerceNumeric(read, wanted, context) ?? read;
                });
                entry.instructions.push({ kind: 'call', func: { kind: 'var', name: target.name, type: { kind: 'function', returnType: target.returnType, parameters: target.parameters } }, args, type: target.returnType });
            }
            entry.instructions.push({ kind: 'ret' });
        }
        finally
        {
            context.currentBlock = outer;
        }
    }
    return emitClosure(context, { name, returnType: llvmVoidType, parameters }, [], true, { arity: parameters.length - 1, rest });
}

function isNativeInteger(type: LLVMIRType): boolean
{
    return type.kind === 'i8' || type.kind === 'i16' || type.kind === 'i32' || type.kind === 'i64';
}

/** `name` and `length`, as every function has them: not enumerable, not writable */
export function emitFunctionDescription(context: LLVMCodeGenContext, closure: LLVMIRValue, name: string, length: number): void
{
    ensureJSObjectRuntime(context);
    const props = functionProps(context, closure);
    defineHidden(context, props, 'name', emitECMAScriptStringLiteral(new ConstantExpression(name), context));
    defineHidden(context, props, 'length', { kind: 'const-float', value: length, type: f64Type });
}

export function defineHidden(context: LLVMCodeGenContext, object: LLVMIRValue, key: string, value: LLVMIRValue): void
{
    call(context, 'JSObject.defineOwn', [object, emitKey(context, key), toPropertySlot(context, value), { kind: 'const-int', value: 4, type: i32Type }]);
}

/** gives the function `closure` its `prototype` object, whose `constructor` it is, unless it has one */
export function emitFunctionPrototype(context: LLVMCodeGenContext, closure: LLVMIRValue): void
{
    ensureJSObjectRuntime(context);
    call(context, 'JSObject.ensurePrototype', [asPointer(context, closure, bytePointer), toPropertySlot(context, closure), emitKey(context, 'prototype'), emitKey(context, 'constructor')]);
}

/** Emits `Foo.__proto()` (method table) and `Foo.__ctor()` (static properties) for a plain class. */
const stringSemantic: Type<any> = { kind: 'primitive', name: 'string' };

// the attributes of a property (`attr...` in js-object.tsn): a class puts its methods and accessors on its prototype not enumerable
const attrWritable = 2;
const attrConfigurable = 4;

/**
 * A half of the accessor `name` of a plain class as the runtime calls it (`PropertyAccessor` in js-object.tsn): a function closure taking the
 * receiver (and the value, for a setter) as property slots, which calls the typed method `Foo.__get_name` / `Foo.__set_name` and hands back a
 * property slot. A null closure when the class has no such half.
 */
function emitAccessorHalf(context: LLVMCodeGenContext, className: string, name: string, half: '__get_' | '__set_', isStatic = false): LLVMIRValue
{
    const method = context.module.functions.find(func => func.name === `${className}.${half}${name}`);
    // (the method of a static accessor takes no receiver)
    const receivers = isStatic ? 0 : 1;
    if (!method || method.parameters.length < receivers)
        return { kind: 'const-null', type: closurePointer };
    const thunkName = `${method.name}.accessor`;
    const getter = half === '__get_';
    const parameters = [{ name: '__env', type: bytePointer }, { name: 'self', type: slotType }, ...(getter ? [] : [{ name: 'value', type: slotType }])];
    const returnType: LLVMIRType = getter ? slotType : llvmVoidType;
    if (!context.module.functions.some(func => func.name === thunkName))
    {
        const entry: LLVMIRBasicBlock = { kind: 'block', label: `${context.nextLabel('accessor')}_entry`, instructions: [] };
        context.module.functions.push({ kind: 'function', name: thunkName, returnType, parameters, blocks: [entry], linkage: 'internal' });
        const outer = context.currentBlock;
        context.currentBlock = entry;
        try
        {
            const args = isStatic ? [] : [convertResult(context, { kind: 'ssa', name: 'self', type: slotType }, method.parameters[0]!.type)];
            if (!getter && method.parameters[receivers])
                args.push(fromPropertySlot(context, { kind: 'ssa', name: 'value', type: slotType }, method.parameters[receivers]!.type));
            const result = method.returnType.kind === 'void' ? undefined : context.nextSSA();
            entry.instructions.push({
                kind: 'call', ...(result ? { result } : {}),
                func: { kind: 'var', name: method.name, type: { kind: 'function', returnType: method.returnType, parameters: method.parameters } },
                args, type: method.returnType,
            });
            if (getter)
            {
                const value: LLVMIRValue = result ? { kind: 'ssa', name: result, type: method.returnType } : { kind: 'const-null', type: slotType };
                context.currentBlock!.instructions.push({ kind: 'ret', value: result ? toPropertySlot(context, value) : value });
            }
            else
                context.currentBlock!.instructions.push({ kind: 'ret' });
        }
        finally
        {
            context.currentBlock = outer;
        }
    }
    return emitClosure(context, { name: thunkName, returnType, parameters }, [], false, { arity: 0, rest: false, explicitThis: true });
}

export function emitPlainClassSupport(
    context: LLVMCodeGenContext,
    className: string,
    cls: ClassType<any>,
    methodNames: string[],
    staticMethods: { name: string; symbol: string; arity: number; rest: boolean }[],
    staticInitializers: { name: string; emit: () => LLVMIRValue | undefined; semantic: Type<any> | undefined }[],
    baseConstructor?: () => LLVMIRValue | undefined,
    /** the name in the source (a class moved out of a function has another one here) */
    displayName = className,
): void
{
    ensureJSObjectRuntime(context);
    const base = cls.superClass?.kind === 'class' ? cls.superClass : cls.superClass?.name ? lookupRegisteredClass(cls.superClass.name) : undefined;

    defineSingleton(context, className, '__proto', () => createClassObject(context, className, '__proto', base, baseConstructor), prototype =>
    {
        call(context, 'JSObject.nameClass', [prototype, emitKey(context, displayName)]);
        const methodAttributes: LLVMIRValue = { kind: 'const-int', value: attrWritable + attrConfigurable, type: i32Type };
        for (const method of methodNames)
        {
            const fn = context.module.functions.find(func => func.name === `${className}.${method}`);
            if (!fn)
                continue;
            // a closure flagged as a method: called through a property it receives the receiver as `this`
            // (the `__get_x` / `__set_x` halves too: a read of `x` through a class the compiler knows calls them by name)
            const closure = emitMethodClosure(context, { name: fn.name, returnType: fn.returnType, parameters: fn.parameters }, (cls.instanceType as { properties?: Map<PropertyKey, { type: unknown }> }).properties?.get(method)?.type);
            call(context, 'JSObject.defineOwn', [prototype, emitKey(context, method), toPropertySlot(context, closure), methodAttributes]);
        }
        // `get x()` / `set x(v)`: the accessor property `x`, which any read or write of `x` finds (also where the class is not known)
        for (const [name, accessor] of cls.accessors ?? [])
        {
            if (accessor.static)
                continue;
            const getter = accessor.get ? emitAccessorHalf(context, className, name, '__get_') : { kind: 'const-null' as const, type: closurePointer };
            const setter = accessor.set ? emitAccessorHalf(context, className, name, '__set_') : { kind: 'const-null' as const, type: closurePointer };
            call(context, 'JSObject.defineAccessor', [prototype, emitKey(context, name), getter, setter, { kind: 'const-int', value: attrConfigurable, type: i32Type }]);
        }
        // `x.constructor` is the class
        call(context, 'JSObject.defineOwn', [prototype, emitKey(context, 'constructor'), toPropertySlot(context, emitSingletonAccessor(context, className, '__value')), methodAttributes]);
    });

    defineSingleton(context, className, '__value', () => createClassFunction(context, className, displayName), value =>
    {
        const statics = emitSingletonAccessor(context, className, '__ctor');
        call(context, 'JSObject.classValue', [asPointer(context, value, bytePointer), asPointer(context, createConstructClosure(context, className, !!cls.constructorRest), bytePointer), statics]);
        const prototype = toPropertySlot(context, emitSingletonAccessor(context, className, '__proto'));
        call(context, 'JSObject.defineOwn', [statics, emitKey(context, 'prototype'), prototype, { kind: 'const-int', value: 0, type: i32Type }]);
    });

    defineSingleton(context, className, '__ctor', () => createClassObject(context, className, '__ctor', base), constructorObject =>
    {
        writeProperty(context, constructorObject, 'name', emitECMAScriptStringLiteral(new ConstantExpression(displayName), context), stringSemantic);
        if (cls.staticType.kind !== 'object' || !cls.staticType.properties.has('length'))
            defineHidden(context, constructorObject, 'length', { kind: 'const-float', value: cls.constructorLength ?? 0, type: f64Type });
        // the static methods and accessors, for what only holds the class (`c: typeof Foo`)
        for (const method of staticMethods)
        {
            const fn = context.module.functions.find(func => func.name === method.symbol);
            if (!fn)
                continue;
            const closure = emitFunctionValue(context, fn.name, fn.returnType, fn.parameters, { arity: method.arity, rest: method.rest });
            call(context, 'JSObject.defineOwn', [constructorObject, emitKey(context, method.name), toPropertySlot(context, closure), { kind: 'const-int', value: attrWritable + attrConfigurable, type: i32Type }]);
        }
        for (const [name, accessor] of cls.accessors ?? [])
        {
            if (!accessor.static)
                continue;
            const getter = accessor.get ? emitAccessorHalf(context, className, name, '__get_', true) : { kind: 'const-null' as const, type: closurePointer };
            const setter = accessor.set ? emitAccessorHalf(context, className, name, '__set_', true) : { kind: 'const-null' as const, type: closurePointer };
            call(context, 'JSObject.defineAccessor', [constructorObject, emitKey(context, name), getter, setter, { kind: 'const-int', value: attrConfigurable, type: i32Type }]);
        }
        for (const initializer of staticInitializers)
        {
            const value = initializer.emit();
            if (value)
                writeProperty(context, constructorObject, initializer.name, value, initializer.semantic);
        }
    });
}

/** the plain class a value expression statically has (through `T | undefined`, imports and aliases), if any */
export function plainClassOf(context: LLVMCodeGenContext, node: unknown): ClassType<any> | undefined
{
    const found = classOf(context, node);
    return isPlainClass(found) ? found : undefined;
}

/** the class (native or plain) a value expression statically has, if the inference could name it */
export function classOf(context: LLVMCodeGenContext, node: unknown): ClassType<any> | undefined
{
    const typeContext = context.executedPhases.llvmInferType as LLVMTypeInferenceContext | undefined;
    if (!typeContext || !node)
        return undefined;
    // `new Foo(...)` is a Foo whatever the inference recorded for the expression
    const instantiated = node as { type?: string; callExpression?: { method?: { name?: unknown; value?: unknown } } };
    if (instantiated.type === 'instantiate')
    {
        const method = instantiated.callExpression?.method;
        const className = typeof method?.name === 'string' ? method.name : typeof method?.value === 'string' ? method.value : undefined;
        const created = className ? lookupRegisteredClass(className) : undefined;
        if (created)
            return created;
    }
    let type = getSemanticType(typeContext, node as never);
    const name = (node as { name?: unknown }).name;
    if (!type && typeof name === 'string')
        type = getActiveSemanticVariableType(typeContext, name);
    for (let guard = 0; type && guard < 4; guard++)
    {
        if (type.kind === 'typeRef')
        {
            const registered: Type<any> | undefined = type.name ? lookupRegisteredClass(type.name) : undefined;
            type = registered ?? (type.name ? aliasNamed(typeContext, type.name) : undefined) ?? resolveLLVMTypeReference(typeContext, type) ?? (type.base as Type<any> | undefined);
        }
        else if (type.kind === 'union')
        {
            const present = type.members.filter(member => !(member.kind === 'primitive' && (member.name === 'undefined' || member.name === 'null')));
            type = present.length === 1 ? present[0] : undefined;
        }
        else
            break;
    }
    // the class itself (`typeof Foo`) is a function value, not an instance of the class
    if (type?.kind !== 'class' || type.classValue && !type.classValue.native)
        return undefined;
    return lookupRegisteredClass(type.name) ?? type;
}

/**
 * `x.m()` where `x` is a union of plain classes (`A | B | undefined`) that all declare `m`: the signature of `m`.
 * The call goes through the prototype chain of whatever object is there (`callMethod`).
 */
export function unionPlainMethod(context: LLVMCodeGenContext, node: unknown, name: string): Type<any> | undefined
{
    const typeContext = context.executedPhases.llvmInferType as LLVMTypeInferenceContext | undefined;
    if (!typeContext || !node)
        return undefined;
    const resolveMember = (member: Type<any> | undefined): Type<any> | undefined =>
    {
        let type = member;
        for (let guard = 0; type && guard < 4 && type.kind === 'typeRef'; guard++)
        {
            const registered: Type<any> | undefined = type.name ? lookupRegisteredClass(type.name) : undefined;
            type = registered ?? (type.name ? aliasNamed(typeContext, type.name) : undefined) ?? resolveLLVMTypeReference(typeContext, type) ?? (type.base as Type<any> | undefined);
        }
        return type;
    };
    let type = resolveMember(getSemanticType(typeContext, node as never));
    if (type?.kind !== 'union')
        return undefined;
    const present = type.members.filter(member => !(member.kind === 'primitive' && (member.name === 'undefined' || member.name === 'null')));
    let signature: Type<any> | undefined;
    for (const member of present)
    {
        const resolved = resolveMember(member);
        const cls = resolved?.kind === 'class' ? lookupRegisteredClass(resolved.name) ?? resolved : undefined;
        if (!cls || !isPlainClass(cls) || cls.instanceType.kind !== 'object')
            return undefined;
        const found = cls.instanceType.properties.get(name)?.type;
        if (found?.kind !== 'function')
            return undefined;
        signature ??= found;
    }
    type = undefined;
    return signature;
}

/** the accessor half (`__get_x` / `__set_x`) call on a plain object: found through the prototype chain */
export function callAccessor(
    context: LLVMCodeGenContext,
    object: LLVMIRValue,
    half: '__get_' | '__set_',
    name: string,
    returnType: LLVMIRType,
    args: LLVMIRValue[],
): LLVMIRValue | undefined
{
    return callMethod(context, object, `${half}${name}`, returnType, args.map((arg, i) => ({ name: `arg${i}`, type: arg.type })), args);
}

export { isSlotType };
