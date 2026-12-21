/**
 * What `rustc` adds to every program: the instances of `std::rt::lang_start` and of what it calls for this crate's `main`
 * (std gives them as generic functions), the C `main`, and the allocator's entry points.
 */
import type { LLVMIRFunction, LLVMIRInstruction, LLVMIRModule, LLVMIRParameter, LLVMIRType, LLVMIRValue } from '../../llvm-adapter/llvm-ir-ast.js';
import { bytes, entryAttributes, functionAttributes, type ModuleBuilder, packed, pointer, voidType } from './emit.js';
import { functionSymbol } from './symbols.js';
import type { Toolchain } from './toolchain.js';

const i8: LLVMIRType = { kind: 'i8' };
const i32: LLVMIRType = { kind: 'i32' };
const i64: LLVMIRType = { kind: 'i64' };
const ssa = (name: string, type: LLVMIRType = pointer): LLVMIRValue => ({ kind: 'ssa', name, type });
const global = (name: string): LLVMIRValue & { kind: 'var' } => ({ kind: 'var', name, type: pointer });
const slot = (name: string, size: number, align: number): LLVMIRInstruction => ({ kind: 'alloca', result: name, type: { kind: 'array', elementType: i8, count: size }, align });

function define(module: LLVMIRModule, name: string, returnType: LLVMIRType, parameters: LLVMIRParameter[], blocks: Record<string, LLVMIRInstruction[]>, extra: Partial<LLVMIRFunction>): void
{
    module.functions.push({
        kind: 'function', name, returnType, parameters, unnamedAddr: true,
        blocks: Object.entries(blocks).map(([label, instructions]) => ({ kind: 'block', label, instructions })), ...extra,
    });
}

export function addStart(builder: ModuleBuilder, items: Map<string, () => void>): void
{
    const { module, crate, toolchain: { std, core } } = builder;
    const callOnce = `INtNtNt${core}3ops8function6FnOnce`;
    const start = builder.symbolOfStart;
    const closure = `_RNCINvNt${std}2rt10lang_startuE0${crate}`;
    const closureType = `NCINvNt${std}2rt10lang_startuE0`;
    const shim = `_RNSNvY${closureType}${callOnce}uE9call_once6vtable${crate}`;
    const closureOnce = `_RNvY${closureType}${callOnce}uE9call_once${crate}`;
    const pointerOnce = `_RNvYFEu${callOnce}uE9call_once${crate}`;
    const backtrace = `_RINvNtNt${std}3sys9backtrace28___rust_begin_short_backtraceFEuuE${crate}`;
    // (`NtB5_`: the crate's path again, as its place in the symbol)
    const report = `_RNvXsZ_Nt${std}7processuNtB5_11Termination6report${crate}`;
    const aligned = ['align 8'];
    const inline = { linkage: 'internal', attributes: functionAttributes('inlinehint') } as const;
    const parameter = (name: string, type: LLVMIRType = pointer, attributes?: string[]): LLVMIRParameter => ({ name, type, ...(attributes ? { attributes } : {}) });

    items.set(start, () =>
    {
        const header = bytes([0, 0, 0, 0, 0, 0, 0, 0, 8, 0, 0, 0, 0, 0, 0, 0, 8, 0, 0, 0, 0, 0, 0, 0]);
        const vtable = builder.constant(packed(header, global(shim), global(closure), global(closure)), 8);
        define(module, start, i64, [parameter('main'), parameter('argc', i64), parameter('argv'), parameter('sigpipe', i8)], {
            start: [
                slot('closure', 8, 8),
                { kind: 'store', value: ssa('main'), ptr: ssa('closure'), align: 8 },
                {
                    kind: 'call', result: 'code', type: i64,
                    func: builder.declare(functionSymbol(std, 'rt', 'lang_start_internal'), i64,
                        [{ type: pointer }, { type: pointer, attributes: aligned }, { type: i64 }, { type: pointer }, { type: i8 }], functionAttributes()),
                    args: [ssa('closure'), vtable, ssa('argc', i64), ssa('argv'), ssa('sigpipe', i8)], argAttributes: [undefined, aligned],
                },
                { kind: 'ret', value: ssa('code', i64) },
            ],
        }, { visibility: 'hidden', attributes: functionAttributes() });
    });
    items.set(backtrace, () => define(module, backtrace, voidType, [parameter('f')], {
        start: [
            { kind: 'call', type: voidType, func: global(pointerOnce), args: [ssa('f')] },
            { kind: 'inlineasm', asm: '', constraints: '~{memory}', type: voidType, sideEffect: true },
            { kind: 'ret' },
        ],
    }, { linkage: 'internal', attributes: functionAttributes('noinline') }));
    items.set(closure, () => define(module, closure, i32, [parameter('self', pointer, aligned)], {
        start: [
            { kind: 'load', result: 'main', type: pointer, ptr: ssa('self'), align: 8 },
            { kind: 'call', type: voidType, func: global(backtrace), args: [ssa('main')] },
            { kind: 'call', result: 'code', type: i8, func: global(report), args: [] },
            { kind: 'cast', op: 'zext', result: 'result', value: ssa('code', i8), toType: i32 },
            { kind: 'ret', value: ssa('result', i32) },
        ],
    }, inline));
    items.set(shim, () => define(module, shim, i32, [parameter('self')], {
        start: [
            slot('arguments', 0, 1),
            { kind: 'load', result: 'main', type: pointer, ptr: ssa('self'), align: 8 },
            { kind: 'call', result: 'result', type: i32, func: global(closureOnce), args: [ssa('main')] },
            { kind: 'ret', value: ssa('result', i32) },
        ],
    }, inline));
    items.set(report, () => define(module, report, i8, [], { start: [{ kind: 'ret', value: { kind: 'const-int', value: 0, type: i8 } }] }, inline));
    items.set(pointerOnce, () => define(module, pointerOnce, voidType, [parameter('f')], {
        start: [slot('arguments', 0, 1), { kind: 'call', type: voidType, func: { kind: 'ssa', name: 'f', type: pointer }, args: [] }, { kind: 'ret' }],
    }, inline));
    items.set(closureOnce, () =>
    {
        const exception: LLVMIRType = { kind: 'type', fields: [pointer, i32] };
        const second = (result: string): LLVMIRInstruction => ({ kind: 'gep', result, type: i8, ptr: ssa('exception'), indices: [{ kind: 'const-int', value: 8, type: i64 }] });
        define(module, closureOnce, i32, [parameter('main')], {
            start: [
                slot('exception', 16, 8), slot('arguments', 0, 1), slot('closure', 8, 8),
                { kind: 'store', value: ssa('main'), ptr: ssa('closure'), align: 8 },
                { kind: 'invoke', result: 'result', type: i32, func: global(closure), args: [ssa('closure')], argAttributes: [aligned], normalLabel: 'done', unwindLabel: 'cleanup' },
            ],
            resume: [
                { kind: 'load', result: 'object', type: pointer, ptr: ssa('exception'), align: 8 },
                second('selectorSlot'),
                { kind: 'load', result: 'selector', type: i32, ptr: ssa('selectorSlot', { kind: 'ptr', to: i32 }), align: 8 },
                { kind: 'insertvalue', result: 'half', aggregate: { kind: 'const-poison', type: exception }, value: ssa('object'), index: 0 },
                { kind: 'insertvalue', result: 'whole', aggregate: ssa('half', exception), value: ssa('selector', i32), index: 1 },
                { kind: 'resume', value: ssa('whole', exception) },
            ],
            cleanup: [
                { kind: 'landingpad', result: 'pad', type: exception, clauses: [], cleanup: true },
                { kind: 'extractvalue', result: 'caught', aggregate: ssa('pad', exception), index: 0 },
                { kind: 'extractvalue', result: 'caughtSelector', aggregate: ssa('pad', exception), index: 1 },
                { kind: 'store', value: ssa('caught'), ptr: ssa('exception'), align: 8 },
                second('slot'),
                { kind: 'store', value: ssa('caughtSelector', i32), ptr: ssa('slot', { kind: 'ptr', to: i32 }), align: 8 },
                { kind: 'br', label: 'resume' },
            ],
            done: [{ kind: 'ret', value: ssa('result', i32) }],
        }, { ...inline, personality: 'rust_eh_personality' });
        builder.declare('rust_eh_personality', i32, [{ type: i32 }, { type: i32 }, { type: i64 }, { type: pointer }, { type: pointer }], functionAttributes('nounwind'));
    });
    // ('~': the C `main` comes after every Rust function)
    items.set('~main', () => define(module, 'main', i32, [parameter('argc', i32), parameter('argv')], {
        top: [
            { kind: 'cast', op: 'sext', result: 'count', value: ssa('argc', i32), toType: i64 },
            {
                kind: 'call', result: 'code', type: i64, func: global(start),
                args: [global(functionSymbol(crate, 'main')), ssa('count', i64), ssa('argv'), { kind: 'const-int', value: 0, type: i8 }],
            },
            { kind: 'cast', op: 'trunc', result: 'result', value: ssa('code', i64), toType: i32 },
            { kind: 'ret', value: ssa('result', i32) },
        ],
    }, { attributes: entryAttributes }));
}

/** the module `rustc` adds to an executable: the global allocator is std's own */
export function allocatorModule({ rustc }: Toolchain, target: LLVMIRModule): LLVMIRModule
{
    const module: LLVMIRModule = { kind: 'module', globals: [], functions: [], ...(target.target ? { target: target.target } : {}), ...(target.flags ? { flags: target.flags } : {}) };
    const size = { type: i64 };
    const align = { type: i64, attributes: ['allocalign'] };
    const memory = { type: pointer, attributes: ['allocptr'] };
    const family = (...own: string[]): string[] => [...own, ...functionAttributes(), '"alloc-family"="__rust_alloc"'];
    const entry = (name: string, implementation: string, returnType: LLVMIRType, parameters: { type: LLVMIRType; attributes?: string[] }[], attributes: string[]): void =>
    {
        const names = parameters.map((parameter, index) => ({ name: `p${index}`, ...parameter }));
        const returns = returnType.kind === 'void';
        define(module, functionSymbol(rustc, name), returnType, names, {
            start: [
                {
                    kind: 'call', tail: true, type: returnType, func: global(functionSymbol(rustc, implementation)),
                    args: names.map(({ name: parameter, type }) => ssa(parameter, type)), ...(returns ? {} : { result: 'result' }),
                },
                returns ? { kind: 'ret' } : { kind: 'ret', value: ssa('result', returnType) },
            ],
        }, { attributes, ...(returns ? {} : { returnAttributes: ['noalias'] }) });
        module.functions.push({
            kind: 'function', name: functionSymbol(rustc, implementation), returnType, blocks: [], visibility: 'hidden', unnamedAddr: true,
            parameters: names.map(({ name: parameter, type }) => ({ name: parameter, type })),
        });
    };
    entry('__rust_alloc', '__rdl_alloc', pointer, [size, align], family('allockind("alloc,uninitialized,aligned")', 'allocsize(0)'));
    entry('__rust_dealloc', '__rdl_dealloc', voidType, [memory, size, size], family('allockind("free")'));
    entry('__rust_realloc', '__rdl_realloc', pointer, [memory, size, align, size], family('allockind("realloc,aligned")', 'allocsize(3)'));
    entry('__rust_alloc_zeroed', '__rdl_alloc_zeroed', pointer, [size, align], family('allockind("alloc,zeroed,aligned")', 'allocsize(0)'));
    define(module, functionSymbol(rustc, '__rust_no_alloc_shim_is_unstable_v2'), voidType, [], { start: [{ kind: 'ret' }] }, { attributes: functionAttributes() });
    return module;
}
