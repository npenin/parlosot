import { runtimeFile } from '../shared/source-root.js';
import { CompilationTarget } from '../compiler/types.js';
import { ModuleScheduler } from '../compiler/module-scheduler.js';
import { resolveImportMeta } from '../compiler/llvm/plugins/import-meta.js';
import { qualifyOwnFunctions } from '../compiler/semantic/plugins/resolve-import/_qualify-classes.js';
import { LLVMCodeGenerator } from '../compiler/llvm/codeGenerator.js';
import { LLVMLoweringAnalyzer, LLVMGenericLoweringWalker, LLVMStdlibCStringLoweringPlugin, LLVMStringConcatLoweringPlugin } from '../compiler/llvm/lowering.js';
import { withPresets, type ExtensionPreset, type PresetEntry } from './presets.js';

import { Int32EmitPlugin } from '../compiler/llvm/plugins/parser/int32-emit.js';
import { StringLiteralEmitPlugin } from '../compiler/llvm/plugins/parser/string-emit.js';
import { IdentifierEmitPlugin } from '../compiler/llvm/plugins/parser/identifier-emit.js';
import { CallEmitPlugin } from '../compiler/llvm/plugins/parser/call-emit.js';
import { InstantiateEmitPlugin } from '../compiler/llvm/plugins/parser/instantiate-emit.js';
import { ObjectLiteralEmitPlugin } from '../compiler/llvm/plugins/parser/object-literal-emit.js';
import { ArrayEmitPlugin } from '../compiler/llvm/plugins/parser/array-emit.js';
import { MemberEmitPlugin } from '../compiler/llvm/plugins/parser/member-emit.js';
import { TernaryEmitPlugin } from '../compiler/llvm/plugins/expressions/ternary-emit.js';
import { BinaryExpressionEmitPlugin } from '../compiler/llvm/plugins/expressions/binary-emit.js';
import { HeldReferenceEmitPlugin } from '../compiler/llvm/plugins/expressions/held-reference-emit.js';
import { AssignmentEmitPlugin } from '../compiler/llvm/plugins/statements/assignment-emit.js';
import { UnaryExpressionEmitPlugin } from '../compiler/llvm/plugins/expressions/unary-emit.js';

// import { AdditionOperatorPlugin } from '../compiler/llvm/plugins/operators/addition-emit.js';
// import { SubtractionOperatorPlugin } from '../compiler/llvm/plugins/operators/subtraction-emit.js';
// import { MultiplicationOperatorPlugin } from '../compiler/llvm/plugins/operators/multiplication-emit.js';
// import { DivisionOperatorPlugin } from '../compiler/llvm/plugins/operators/division-emit.js';
// import { ModuloOperatorPlugin } from '../compiler/llvm/plugins/operators/modulo-emit.js';
// import { AssignmentEmitPlugin } from '../compiler/llvm/plugins/operators/assignment-emit.js';

// import { EqualOperatorPlugin } from '../compiler/llvm/plugins/operators/equal-emit.js';
// import { NotEqualOperatorPlugin } from '../compiler/llvm/plugins/operators/not-equal-emit.js';
// import { LessThanOperatorPlugin } from '../compiler/llvm/plugins/operators/less-than-emit.js';
// import { GreaterThanOperatorPlugin } from '../compiler/llvm/plugins/operators/greater-than-emit.js';
// import { LessThanOrEqualOperatorPlugin } from '../compiler/llvm/plugins/operators/less-than-or-equal-emit.js';
// import { GreaterThanOrEqualOperatorPlugin } from '../compiler/llvm/plugins/operators/greater-than-or-equal-emit.js';
// import { InstanceofOperatorPlugin } from '../compiler/llvm/plugins/operators/instanceof-emit.js';

// import { LogicalAndOperatorPlugin } from '../compiler/llvm/plugins/operators/logical-and-emit.js';
// import { LogicalOrOperatorPlugin } from '../compiler/llvm/plugins/operators/logical-or-emit.js';
// import { LogicalNotOperatorPlugin } from '../compiler/llvm/plugins/operators/logical-not-emit.js';

// import { BitwiseAndOperatorPlugin } from '../compiler/llvm/plugins/operators/bitwise-and-emit.js';
// import { BitwiseOrOperatorPlugin } from '../compiler/llvm/plugins/operators/bitwise-or-emit.js';
// import { BitwiseXorOperatorPlugin } from '../compiler/llvm/plugins/operators/bitwise-xor-emit.js';
// import { BitwiseNotOperatorPlugin } from '../compiler/llvm/plugins/operators/bitwise-not-emit.js';

// import { UnaryMinusOperatorPlugin } from '../compiler/llvm/plugins/operators/unary-minus-emit.js';
// import { UnaryPlusOperatorPlugin } from '../compiler/llvm/plugins/operators/unary-plus-emit.js';
// import { IncrementOperatorPlugin } from '../compiler/llvm/plugins/operators/increment-emit.js';
// import { DecrementOperatorPlugin } from '../compiler/llvm/plugins/operators/decrement-emit.js';

// import { TypeofOperatorPlugin } from '../compiler/llvm/plugins/operators/typeof-emit.js';
// import { VoidOperatorPlugin } from '../compiler/llvm/plugins/operators/void-emit.js';
// import { DeleteOperatorPlugin } from '../compiler/llvm/plugins/operators/delete-emit.js';
// import { OptionalChainingEmitPlugin } from '../compiler/llvm/plugins/operators/optional-chaining-emit.js';

import { VariableDeclarationEmitPlugin } from '../compiler/llvm/plugins/statements/variable-declaration-emit.js';
import { FunctionDeclarationEmitPlugin } from '../compiler/llvm/plugins/statements/function-declaration-emit.js';
import { ReturnStatementEmitPlugin } from '../compiler/llvm/plugins/statements/return-emit.js';
import { ExpressionStatementEmitPlugin } from '../compiler/llvm/plugins/statements/expression-statement-emit.js';
import { BraceBlockStatementEmitPlugin } from '../compiler/llvm/plugins/statements/block-emit.js';

import { IfStatementEmitPlugin } from '../compiler/llvm/plugins/statements/if-emit.js';
import { TryStatementEmitPlugin } from '../compiler/llvm/plugins/statements/try-emit.js';
import { DoWhileStatementEmitPlugin } from '../compiler/llvm/plugins/statements/do-while-emit.js';
import { WhileStatementEmitPlugin } from '../compiler/llvm/plugins/statements/while-emit.js';
import { ForStatementEmitPlugin } from '../compiler/llvm/plugins/statements/for-emit.js';
import { SwitchStatementEmitPlugin } from '../compiler/llvm/plugins/statements/switch-emit.js';
import { BreakStatementEmitPlugin } from '../compiler/llvm/plugins/statements/break-emit.js';
import { ContinueStatementEmitPlugin } from '../compiler/llvm/plugins/statements/continue-emit.js';

import { ClassDeclarationEmitPlugin } from '../compiler/llvm/plugins/statements/class-declaration-emit.js';
import { EnumDeclarationEmitPlugin } from '../compiler/llvm/plugins/statements/enum-declaration-emit.js';
import { ImportDeclarationEmitPlugin } from '../compiler/llvm/plugins/statements/import-declaration-emit.js';
import { ExportDeclarationEmitPlugin } from '../compiler/llvm/plugins/statements/export-declaration-emit.js';
import { InterfaceDeclarationEmitPlugin } from '../compiler/llvm/plugins/statements/interface-declaration-emit.js';
import { TypeAliasDeclarationEmitPlugin } from '../compiler/llvm/plugins/statements/type-alias-declaration-emit.js';
import type { Extension } from '../shared/extension-loader.js';
import type { LLVMIRType } from '../llvm-adapter/llvm-ir-ast.js';
import { ImportResolverAnalyzer } from '../compiler/semantic/plugins/resolve-import/root.js';
// import { StrictEqualOperatorPlugin } from '../compiler/llvm/plugins/operators/strict-equal-emit.js';
// import { StrictNotEqualOperatorPlugin } from '../compiler/llvm/plugins/operators/strict-not-equal-emit.js';
import { LifetimeAnalyzer } from '../compiler/semantic/walkers/lifetime.js';
import type { CompilerExtension, NoPhaseSupport } from '../index.js';
import { LLVMTypeInferenceAnalyzer } from '../compiler/llvm/plugins/type-inference.js';
import { LLVMStdlibUsageAnalyzer } from '../compiler/llvm/plugins/stdlib-usage.js';
import { LLVMStringUsageAnalyzer } from '../compiler/llvm/plugins/string-usage.js';
import { BorrowChecker } from '../compiler/semantic/ownership.js';
import { ownershipPlugins } from '../compiler/llvm/plugins/ownership/index.js';
import { ModuleRenderPlugin } from '../llvm-adapter/serializer/ModuleRenderPlugin.js';
import { FunctionRenderPlugin } from '../llvm-adapter/serializer/FunctionRenderPlugin.js';
import { BlockRenderPlugin } from '../llvm-adapter/serializer/BlockRenderPlugin.js';
import { GlobalRenderPlugin } from '../llvm-adapter/serializer/GlobalRenderPlugin.js';
import { BinOpRenderPlugin } from '../llvm-adapter/serializer/BinOpRenderPlugin.js';
import { ICmpRenderPlugin } from '../llvm-adapter/serializer/ICmpRenderPlugin.js';
import { FCmpRenderPlugin } from '../llvm-adapter/serializer/FCmpRenderPlugin.js';
import { AllocaRenderPlugin } from '../llvm-adapter/serializer/AllocaRenderPlugin.js';
import { LoadRenderPlugin } from '../llvm-adapter/serializer/LoadRenderPlugin.js';
import { StoreRenderPlugin } from '../llvm-adapter/serializer/StoreRenderPlugin.js';
import { CallRenderPlugin } from '../llvm-adapter/serializer/CallRenderPlugin.js';
import { RetRenderPlugin } from '../llvm-adapter/serializer/RetRenderPlugin.js';
import { AtomicRmwRenderPlugin } from '../llvm-adapter/serializer/AtomicRmwRenderPlugin.js';
import { BranchRenderPlugin } from '../llvm-adapter/serializer/BranchRenderPlugin.js';
import { CastRenderPlugin } from '../llvm-adapter/serializer/CastRenderPlugin.js';
import { CatchRenderPlugin } from '../llvm-adapter/serializer/CatchRenderPlugin.js';
import { CmpXchgRenderPlugin } from '../llvm-adapter/serializer/CmpXchgRenderPlugin.js';
import { CommentRenderPlugin } from '../llvm-adapter/serializer/CommentRenderPlugin.js';
import { CondBranchRenderPlugin } from '../llvm-adapter/serializer/CondBranchRenderPlugin.js';
import { ExtractElementRenderPlugin } from '../llvm-adapter/serializer/ExtractElementRenderPlugin.js';
import { FenceRenderPlugin } from '../llvm-adapter/serializer/FenceRenderPlugin.js';
import { GepRenderPlugin } from '../llvm-adapter/serializer/GepRenderPlugin.js';
import { InlineAsmRenderPlugin } from '../llvm-adapter/serializer/InlineAsmRenderPlugin.js';
import { InsertElementRenderPlugin } from '../llvm-adapter/serializer/InsertElementRenderPlugin.js';
import { LabelRenderPlugin } from '../llvm-adapter/serializer/LabelRenderPlugin.js';
import { LandingPadRenderPlugin } from '../llvm-adapter/serializer/LandingPadRenderPlugin.js';
import { MemCpyRenderPlugin } from '../llvm-adapter/serializer/MemCpyRenderPlugin.js';
import { MemSetRenderPlugin } from '../llvm-adapter/serializer/MemSetRenderPlugin.js';
import { PhiRenderPlugin } from '../llvm-adapter/serializer/PhiRenderPlugin.js';
import { ResumeRenderPlugin } from '../llvm-adapter/serializer/ResumeRenderPlugin.js';
import { SelectRenderPlugin } from '../llvm-adapter/serializer/SelectRenderPlugin.js';
import { ShuffleVectorRenderPlugin } from '../llvm-adapter/serializer/ShuffleVectorRenderPlugin.js';
import { SwitchRenderPlugin } from '../llvm-adapter/serializer/SwitchRenderPlugin.js';
import type { LLVMRenderPlugin } from '../llvm-adapter/serializer/types.js';
import { UnreachableRenderPlugin } from '../llvm-adapter/serializer/UnreachableRenderPlugin.js';
import { LLVMNodeRenderEngine } from '../llvm-adapter/serializer/core-renderer.js';
import { u32Operators as u32Operators } from "../compiler/plugins/ecmascript-base/u32.operators.js";
import { i1Operators as i1Operators } from "../compiler/plugins/ecmascript-base/i1.js";
import { u8Operators as u8Operators } from "../compiler/plugins/ecmascript-base/u8.operators.js";
import { u64Operators, i64Operators } from "../compiler/plugins/ecmascript-base/u64.operators.js";
import { i32Operators as i32Operators } from "../compiler/plugins/ecmascript-base/i32.js";
import { ptrOperators as ptrOperators, identityOperators, pointerOffsetOperators } from "../compiler/plugins/ecmascript-base/ptr.js";
import { operatorPlugin, operatorPluginOf } from '../shared/operator-registry.js';

import { slotKind } from '../compiler/llvm/array-kinds.js';
import { arrayStructName, configureArrayClass, registerBuiltinMember, registerBuiltinValue, registerHiddenConstructorArguments, registerBoxTag, registerTypeofName, registerPropertyKeyFunction, registerImplicitImport, registerRuntimeModule, registerErrorClass, registerPairArgumentAlias, registerSingleArgumentAlias } from '../compiler/runtime-classes.js';

// The language runtime is written in the language itself (`src/`, next to `dist/`): which module defines which class.
const runtimeSource = (file: string): string => runtimeFile(file);
registerRuntimeModule('JSObject', runtimeSource('js-object.tsn'));
registerRuntimeModule('Value', runtimeSource('value.tsn'));
registerRuntimeModule('Symbol', runtimeSource('value.tsn'));
registerRuntimeModule('BigInt', runtimeSource('bigint.tsn'));
registerRuntimeModule('BigIntValue', runtimeSource('value.tsn'));
registerRuntimeModule('AnyMembers', runtimeSource('any-members.tsn'));
registerRuntimeModule('ExceptionRuntime', runtimeSource('exceptions.tsn'));
registerRuntimeModule('ExceptionHandler', runtimeSource('exceptions.tsn'));
registerRuntimeModule('Error', runtimeSource('error.tsn'));
for (const name of ['TypeError', 'RangeError', 'ReferenceError', 'SyntaxError', 'EvalError', 'URIError', 'AggregateError', 'SuppressedError'])
    registerErrorClass(name);
registerRuntimeModule('ObjectRuntime', runtimeSource('object-runtime.tsn'));
registerRuntimeModule('RegExp', runtimeSource('regexp.tsn'));
registerRuntimeModule('ECMAScriptString', runtimeSource('string.ts'));
registerRuntimeModule('Uint8Array', runtimeSource('uint8array.tsn'));
registerRuntimeModule('ECMAScriptArray', runtimeSource('ecmascript-array.tsn'));
registerRuntimeModule('TypedArray', runtimeSource('typed-array.tsn'));
registerRuntimeModule('ECMAScriptBoolean', runtimeSource('boolean-class.tsn'));
registerRuntimeModule('Math', runtimeSource('number.tsn'));
registerRuntimeModule('Number', runtimeSource('number.tsn'));
registerRuntimeModule('JSON', runtimeSource('json.tsn'));
registerRuntimeModule('Date', runtimeSource('date.tsn'));
registerRuntimeModule('WeakRef', runtimeSource('weak-ref.tsn'));
// the values of the built-ins, built in the dialect the first time one is named as a value (intrinsic-*.tsn)
/** each built-in that is a value: its name, the runtime module and class that build it, and the members still read from the name */
const builtinValueTable: { name: string; file: string; factory: string; staticMembers?: string[] }[] = [
    { name: 'Math', file: 'intrinsic-math', factory: 'BuiltinMath', staticMembers: ['PI', 'E', 'LN2', 'SQRT2'] },
    { name: 'JSON', file: 'intrinsic-json', factory: 'BuiltinJSON' },
    { name: 'Reflect', file: 'intrinsic-json', factory: 'BuiltinReflect' },
    { name: 'parseInt', file: 'intrinsic-globals', factory: 'BuiltinParseInt' },
    { name: 'parseFloat', file: 'intrinsic-globals', factory: 'BuiltinParseFloat' },
    { name: 'isNaN', file: 'intrinsic-globals', factory: 'BuiltinIsNaN' },
    { name: 'isFinite', file: 'intrinsic-globals', factory: 'BuiltinIsFinite' },
    { name: 'Number', file: 'intrinsic-globals', factory: 'BuiltinNumber' },
    { name: 'Object', file: 'intrinsic-constructors', factory: 'BuiltinObject' },
    { name: 'Function', file: 'intrinsic-constructors', factory: 'BuiltinFunction' },
    { name: 'Array', file: 'intrinsic-constructors', factory: 'BuiltinArray' },
    { name: 'String', file: 'intrinsic-constructors', factory: 'BuiltinString' },
    { name: 'Boolean', file: 'intrinsic-constructors', factory: 'BuiltinBoolean' },
    { name: 'Symbol', file: 'intrinsic-constructors', factory: 'BuiltinSymbol', staticMembers: ['asyncIterator', 'hasInstance', 'isConcatSpreadable', 'iterator', 'match', 'matchAll', 'replace', 'search', 'species', 'split', 'toPrimitive', 'toStringTag', 'unscopables'] },
    { name: 'BigInt', file: 'intrinsic-constructors', factory: 'BuiltinBigInt' },
    { name: 'RegExp', file: 'intrinsic-constructors', factory: 'BuiltinRegExp' },
    { name: 'Map', file: 'intrinsic-constructors', factory: 'BuiltinMap' },
    { name: 'Set', file: 'intrinsic-constructors', factory: 'BuiltinSet' },
    { name: 'WeakMap', file: 'intrinsic-constructors', factory: 'BuiltinWeakMap' },
    { name: 'WeakSet', file: 'intrinsic-constructors', factory: 'BuiltinWeakSet' },
];
for (const { name, file, factory, staticMembers } of builtinValueTable)
    registerBuiltinValue(name, runtimeSource(`${file}.tsn`), `${factory}.value`, staticMembers);
registerBuiltinMember('constructor', runtimeSource('intrinsic-constructor-of.tsn'), 'BuiltinConstructors.of');
registerRuntimeModule('EventLoop', runtimeSource('async.tsn'));
registerRuntimeModule('Promise', runtimeSource('async.tsn'));
configureArrayClass('ECMAScriptArray');
// `Map` / `Set` (collections.tsn) compare string keys by content: their constructor takes a trailing `kind` (1 = string keys)
const isStringKey = (typeArguments: readonly unknown[]): number =>
{
    let key = typeArguments[0] as { kind?: string; base?: unknown; name?: string } | undefined;
    while (key?.kind === 'typeRef' && key.base)
        key = key.base as typeof key;
    const isString = key?.kind === 'class' && key.name === 'String'
        || key?.kind === 'primitive' && key.name === 'string'
        || key?.kind === 'typeRef' && key.name === 'string';
    return isString ? 1 : 0;
};
// ... then how their slots are read, to print them
// (a key whose slots are strings counts too: a type alias or a union of literals is not spelled `string`)
/** the key and value types of a `[key, value]` pair type */
const pairTypes = (pair: unknown): unknown[] =>
{
    const found = pair as { kind?: string; elements?: { type?: unknown }[] } | undefined;
    const types: unknown[] = [];
    if (found?.kind === 'tuple' && found.elements)
        for (const element of found.elements)
            types.push(element.type);
    return types;
};
/** a key type that may hold a string or something else (`string | number`, `PropertyKey`): compared by content when it is text */
const mayBeStringKey = (key: unknown): boolean =>
{
    let type = key as { kind?: string; name?: string; base?: unknown; members?: unknown[] } | undefined;
    // a key type nothing says anything about (an element the inference could not type, `any`, `T`) may well be text
    // (`T$box` is how a generic body names a type argument held as a value)
    if (!type || type.kind === 'typeParam' || type.kind === 'primitive' && (type.name === 'any' || type.name === 'unknown') || type.kind === 'typeRef' && type.name?.endsWith('$box'))
        return true;
    if (type?.kind === 'typeRef' && type.name === 'PropertyKey')
        return true;
    while (type?.kind === 'typeRef' && type.base)
        type = type.base as typeof type;
    if (type?.kind !== 'union' || !type.members)
        return false;
    for (const member of type.members)
        if (isStringKey([member]) === 1)
            return true;
    return false;
};
const keyKind = (types: readonly unknown[], slotCode: (type: unknown) => number): number =>
    isStringKey(types) === 1 || slotCode(types[0]) === slotKind({ kind: 'ptr', to: { kind: 'struct', name: 'class.ECMAScriptString', fields: {} } } as never) ? 1
        : mayBeStringKey(types[0]) ? 2 : 0;
// (without type arguments, `new Set(items)` / `new Map(pairs)` take them from the data: strings must compare by content)
registerHiddenConstructorArguments('Map', (written, slotCode, dataElement) =>
{
    const types = written.length ? written : pairTypes(dataElement);
    return [keyKind(types, slotCode), slotCode(types[0]), slotCode(types[1])];
});
registerHiddenConstructorArguments('Set', (written, slotCode, dataElement) =>
{
    const types = written.length || dataElement === undefined ? written : [dataElement];
    return [keyKind(types, slotCode), slotCode(types[0])];
});
// (nothing to tell it at run time, but like them it has one erased copy for the reference types)
registerHiddenConstructorArguments('CollectionIterator', () => []);
// (keep in sync with value.tsn and the constructors of collections.tsn)
registerSingleArgumentAlias(`${arrayStructName().replace(/^class\./, '')}.push`, `${arrayStructName().replace(/^class\./, '')}.push1`);
// `a + b` on strings: no array for the two values
registerPairArgumentAlias('ECMAScriptString.concat', 'ECMAScriptString.concat2');
registerPairArgumentAlias('Math.min', 'Math.min2');
registerPairArgumentAlias('Math.max', 'Math.max2');
registerBoxTag('Map', 10);
registerBoxTag('Set', 11);
registerBoxTag('Symbol', 12);
registerBoxTag('RegExp', 13);
registerBoxTag('BigInt', 14);
// (every element type shares it: the array records its own format)
registerBoxTag('TypedArray', 15);
registerTypeofName('BigInt', 'bigint');
registerTypeofName('Symbol', 'symbol');
registerPropertyKeyFunction('Symbol', 'Symbol.keyText');
registerImplicitImport({ name: 'OwnedMap', from: runtimeSource('owned-map.tsn'), when: 'used' });
registerImplicitImport({ name: 'Math', from: runtimeSource('number.tsn'), when: 'used' });
registerImplicitImport({ name: 'Lend', from: runtimeSource('lend.tsn'), when: 'used' });
registerImplicitImport({ name: 'Number', from: runtimeSource('number.tsn'), when: 'used' });
registerImplicitImport({ name: 'Infinity', from: runtimeSource('number.tsn'), when: 'used' });
registerImplicitImport({ name: 'NaN', from: runtimeSource('number.tsn'), when: 'used' });
// `async function` becomes code using these two
const isAsyncFunction = (node: unknown): boolean => (node as { type?: unknown }).type === 'function-declaration' && !!(node as { isAsync?: boolean }).isAsync;
registerImplicitImport({ name: 'AsyncTask', from: runtimeSource('async.tsn'), when: 'used', triggeredBy: isAsyncFunction });
registerImplicitImport({ name: 'Promise', from: runtimeSource('async.tsn'), when: 'used', triggeredBy: isAsyncFunction });
registerImplicitImport({ name: 'Date', from: runtimeSource('date.tsn'), when: 'used' });
registerImplicitImport({ name: 'WeakRef', from: runtimeSource('weak-ref.tsn'), when: 'used' });
registerImplicitImport({ name: 'setTimeout', from: runtimeSource('async.tsn'), when: 'used' });
registerImplicitImport({ name: 'clearTimeout', from: runtimeSource('async.tsn'), when: 'used' });
registerImplicitImport({ name: 'JSON', from: runtimeSource('json.tsn'), when: 'used' });
registerImplicitImport({ name: 'structuredClone', from: runtimeSource('structured-clone.tsn'), when: 'used' });
registerImplicitImport({ name: 'Symbol', from: runtimeSource('value.tsn'), when: 'used' });
registerImplicitImport({ name: 'BigInt', from: runtimeSource('bigint.tsn'), when: 'used' });
// `BigInt(value)` becomes a call of `BigIntValue.from`
const isBigIntCall = (node: unknown): boolean =>
{
    const call = node as { type?: unknown; source?: unknown; method?: { type?: unknown; name?: unknown } };
    if (call.type !== 'call')
        return false;
    const owner = call.source as { type?: unknown; name?: unknown } | undefined;
    return !owner && call.method?.type === 'param' && call.method.name === 'BigInt' || owner?.type === 'param' && owner.name === 'BigInt';
};
registerImplicitImport({ name: 'BigIntValue', from: runtimeSource('value.tsn'), when: 'used', triggeredBy: isBigIntCall });
// weak collections hold their keys strongly (nothing is ever freed anyway): the same runtime classes
registerImplicitImport({ name: 'TypedArray', from: runtimeSource('typed-array.tsn'), when: 'always' });
// (`Uint8Array` is `TypedArray<u8>` under its ECMAScript name)
registerImplicitImport({ name: 'Uint8Array', from: runtimeSource('uint8array.tsn'), when: 'used', inRuntime: true });
registerImplicitImport({ name: 'ArrayBuffer', from: runtimeSource('typed-array.tsn'), when: 'used' });
for (const name of ['Int8Array', 'Int16Array', 'Uint16Array', 'Int32Array', 'Uint32Array', 'Float32Array', 'Float64Array'])
    registerImplicitImport({ name, from: runtimeSource('uint8array.tsn'), when: 'used' });
registerImplicitImport({ name: 'Map', from: runtimeSource('collections.tsn'), when: 'used' });
registerImplicitImport({ name: 'Set', from: runtimeSource('collections.tsn'), when: 'used' });
// (the copy of `Map` / `Set` made for value types builds the iterator in the program's own module)
registerImplicitImport({ name: 'CollectionIterator', from: runtimeSource('collections.tsn'), when: 'used', triggeredBy: node =>
    (node as { type?: unknown; name?: unknown }).type === 'param' && ['Map', 'Set'].includes((node as { name?: string }).name!) });
registerImplicitImport({ name: 'WeakMap', exportName: 'Map', from: runtimeSource('collections.tsn'), when: 'used' });
registerImplicitImport({ name: 'WeakSet', exportName: 'Set', from: runtimeSource('collections.tsn'), when: 'used' });
registerImplicitImport({ name: 'process', from: 'node:process', when: 'used' });
registerImplicitImport({ name: 'console', from: 'node:console', when: 'used' });
registerImplicitImport({ name: 'crypto', from: 'node:crypto', when: 'used' });
registerImplicitImport({ name: 'Buffer', from: 'node:buffer', when: 'used' });
registerImplicitImport({ name: 'URL', from: 'node:url', when: 'used' });
// (JavaScript output keeps `import.meta`: its own loader answers it)
ModuleScheduler.registerParsedHook((modulePath, program, modules, target) =>
{
    if (target !== CompilationTarget.JavaScript)
        resolveImportMeta(modulePath, program);
});
registerImplicitImport({ name: 'ECMAScriptArray', from: runtimeSource('ecmascript-array.tsn'), when: 'always' });

const PRESET_MINIMAL: ExtensionPreset[] = ['minimal', 'basic', 'full'];
const PRESET_BASIC: ExtensionPreset[] = ['basic', 'full'];
const PRESET_FULL: ExtensionPreset[] = ['full'];

/** two operator tables as one (no array literal with spread in the natively compiled dialect) */
function concatOperators(first: any[], second: any[]): any[]
{
    const all: any[] = [];
    for (let i = 0; i < first.length; i++)
        all.push(first[i]);
    for (let i = 0; i < second.length; i++)
        all.push(second[i]);
    return all;
}

function selectByPreset(entries: PresetEntry<any>[], preset: ExtensionPreset): any[]
{
    const selected: any[] = [];
    if (preset === 'none')
        return selected;

    for (const entry of entries)
        if (!entry.presets || entry.presets.indexOf(preset) >= 0)
            selected.push(entry.plugin);
    return selected;
}

function createEmitPlugins(preset: ExtensionPreset)
{
    return selectByPreset([
        withPresets(new Int32EmitPlugin(), PRESET_MINIMAL),
        withPresets(new StringLiteralEmitPlugin(), PRESET_MINIMAL),
        withPresets(new IdentifierEmitPlugin(), PRESET_MINIMAL),

        withPresets(operatorPluginOf(i1Operators), PRESET_MINIMAL),
        withPresets(operatorPluginOf(u32Operators), PRESET_MINIMAL),
        withPresets(operatorPluginOf(u8Operators), PRESET_MINIMAL),
        withPresets(operatorPluginOf(u64Operators), PRESET_MINIMAL),
        withPresets(operatorPluginOf(i64Operators), PRESET_MINIMAL),
        withPresets(operatorPluginOf(i32Operators), PRESET_MINIMAL),
        withPresets(operatorPluginOf(concatOperators(concatOperators(ptrOperators, identityOperators), pointerOffsetOperators)), PRESET_MINIMAL),
        // withPresets(new AdditionOperatorPlugin(), PRESET_BASIC),
        // withPresets(new SubtractionOperatorPlugin(), PRESET_BASIC),
        // withPresets(new MultiplicationOperatorPlugin(), PRESET_BASIC),
        // withPresets(new DivisionOperatorPlugin(), PRESET_BASIC),
        // withPresets(new ModuloOperatorPlugin(), PRESET_BASIC),
        // withPresets(new AssignmentEmitPlugin(), PRESET_BASIC),
        // withPresets(new UnaryMinusOperatorPlugin(), PRESET_BASIC),
        // withPresets(new UnaryPlusOperatorPlugin(), PRESET_BASIC),

        withPresets(new VariableDeclarationEmitPlugin(), PRESET_BASIC),
        withPresets(new FunctionDeclarationEmitPlugin(), PRESET_BASIC),
        withPresets(new ReturnStatementEmitPlugin(), PRESET_BASIC),
        withPresets(new BraceBlockStatementEmitPlugin(), PRESET_BASIC),
        withPresets(new ExpressionStatementEmitPlugin(), PRESET_BASIC),

        // withPresets(new EqualOperatorPlugin(), PRESET_FULL),
        // withPresets(new NotEqualOperatorPlugin(), PRESET_FULL),
        // withPresets(new LessThanOperatorPlugin(), PRESET_FULL),
        // withPresets(new GreaterThanOperatorPlugin(), PRESET_FULL),
        // withPresets(new LessThanOrEqualOperatorPlugin(), PRESET_FULL),
        // withPresets(new GreaterThanOrEqualOperatorPlugin(), PRESET_FULL),
        // withPresets(new InstanceofOperatorPlugin(), PRESET_FULL),
        // withPresets(new LogicalAndOperatorPlugin(), PRESET_FULL),
        // withPresets(new LogicalOrOperatorPlugin(), PRESET_FULL),
        // withPresets(new LogicalNotOperatorPlugin(), PRESET_FULL),
        // withPresets(new StrictEqualOperatorPlugin(), PRESET_FULL),
        // withPresets(new StrictNotEqualOperatorPlugin(), PRESET_FULL),

        withPresets(new IfStatementEmitPlugin(), PRESET_FULL),
        withPresets(new WhileStatementEmitPlugin(), PRESET_FULL),
        withPresets(new DoWhileStatementEmitPlugin(), PRESET_FULL),
        withPresets(new TryStatementEmitPlugin(), PRESET_FULL),
        withPresets(new ForStatementEmitPlugin(), PRESET_FULL),
        withPresets(new SwitchStatementEmitPlugin(), PRESET_FULL),
        withPresets(new BreakStatementEmitPlugin(), PRESET_FULL),
        withPresets(new ContinueStatementEmitPlugin(), PRESET_FULL),

        withPresets(new CallEmitPlugin(), PRESET_FULL),
        withPresets(new InstantiateEmitPlugin(), PRESET_FULL),
        withPresets(new ArrayEmitPlugin(), PRESET_FULL),
        withPresets(new ObjectLiteralEmitPlugin(), PRESET_FULL),
        withPresets(new TernaryEmitPlugin(), PRESET_FULL),
        withPresets(new BinaryExpressionEmitPlugin(), PRESET_MINIMAL),
        withPresets(new AssignmentEmitPlugin(), PRESET_MINIMAL),
        withPresets(new HeldReferenceEmitPlugin(), PRESET_MINIMAL),
        withPresets(new UnaryExpressionEmitPlugin(), PRESET_MINIMAL),
        withPresets(new MemberEmitPlugin(), PRESET_FULL),

        // withPresets(new BitwiseAndOperatorPlugin(), PRESET_FULL),
        // withPresets(new BitwiseOrOperatorPlugin(), PRESET_FULL),
        // withPresets(new BitwiseXorOperatorPlugin(), PRESET_FULL),
        // withPresets(new BitwiseNotOperatorPlugin(), PRESET_FULL),

        // withPresets(new IncrementOperatorPlugin(), PRESET_FULL),
        // withPresets(new DecrementOperatorPlugin(), PRESET_FULL),

        // withPresets(new TypeofOperatorPlugin(), PRESET_FULL),
        // withPresets(new VoidOperatorPlugin(), PRESET_FULL),
        // withPresets(new DeleteOperatorPlugin(), PRESET_FULL),
        // withPresets(new OptionalChainingEmitPlugin(), PRESET_FULL),

        withPresets(new ClassDeclarationEmitPlugin(), PRESET_FULL),
        withPresets(new InterfaceDeclarationEmitPlugin(), PRESET_FULL),
        withPresets(new TypeAliasDeclarationEmitPlugin(), PRESET_FULL),
        withPresets(new EnumDeclarationEmitPlugin(), PRESET_FULL),
        withPresets(new ImportDeclarationEmitPlugin(), PRESET_FULL),
        withPresets(new ExportDeclarationEmitPlugin(), PRESET_FULL),
    ], preset);
}

export function createLLVMExtension(preset: ExtensionPreset): Extension<LLVMIRType>
{
    return {
        metadata: {
            name: 'llvm',
            version: '1.0.0',
            description: 'LLVM backend: emit plugins, semantic analyzers, and code generator',
        },
        phases: [
            { name: 'resolveImport', enabled: true },
            { name: 'inferType', enabled: true, imports: 'last' },
            // moves, borrows and drops of `owned` code: on the user's AST, before any lowering rewrites it
            { name: 'ownership', enabled: true },
            // anchor: analyses that must see the user's AST sit before it, the backend starts after it
            { name: 'before-target', enabled: true },
            { name: 'llvm-lower', enabled: true },
            { name: 'llvm-stdlib-usage', enabled: true },
            { name: 'llvm-string-usage', enabled: true },
            { name: 'lifetime', enabled: false },
            { name: 'borrow-checker', enabled: false },
            { name: 'llvmInferType', enabled: true },
            { name: 'emit', enabled: true },
        ],

        plugins: [
            new LLVMCodeGenerator(),
            // new ImportResolverAnalyzer() as CompilerExtension<LLVMIRType>,
            new LLVMTypeInferenceAnalyzer(),
            new LLVMLoweringAnalyzer(),
            new LLVMGenericLoweringWalker(),
            new LLVMStdlibCStringLoweringPlugin(),
            // (`"a" + "b"` of constants only is one constant: the plugin finds the string class through its marker)
            new LLVMStringConcatLoweringPlugin(),
            new LLVMStdlibUsageAnalyzer() as NoPhaseSupport<any, any, any>,
            new LLVMStringUsageAnalyzer() as NoPhaseSupport<any, any, any>,
            ...ownershipPlugins as CompilerExtension<LLVMIRType>[],
            new LifetimeAnalyzer(),
            new BorrowChecker(),
            ...createEmitPlugins(preset) as CompilerExtension<LLVMIRType>[],
            ...createInstructionRenderPlugins(),
        ]
    };
}

export function createInstructionRenderPlugins(): LLVMRenderPlugin[]
{
    return [
        new LLVMNodeRenderEngine(),
        new ModuleRenderPlugin(),
        new FunctionRenderPlugin(),
        new BlockRenderPlugin(),
        new GlobalRenderPlugin(),
        new BinOpRenderPlugin(),
        new ICmpRenderPlugin(),
        new FCmpRenderPlugin(),
        new AllocaRenderPlugin(),
        new LoadRenderPlugin(),
        new StoreRenderPlugin(),
        new CallRenderPlugin(),
        new RetRenderPlugin(),
        new BranchRenderPlugin(),
        new CondBranchRenderPlugin(),
        new PhiRenderPlugin(),
        new CastRenderPlugin(),
        new GepRenderPlugin(),
        new SelectRenderPlugin(),
        new UnreachableRenderPlugin(),
        new SwitchRenderPlugin(),
        new MemCpyRenderPlugin(),
        new MemSetRenderPlugin(),
        new AtomicRmwRenderPlugin(),
        new CmpXchgRenderPlugin(),
        new InlineAsmRenderPlugin(),
        new LandingPadRenderPlugin(),
        new ResumeRenderPlugin(),
        new CatchRenderPlugin(),
        new InsertElementRenderPlugin(),
        new ExtractElementRenderPlugin(),
        new ShuffleVectorRenderPlugin(),
        new FenceRenderPlugin(),
        new CommentRenderPlugin(),
        new LabelRenderPlugin(),
    ] as LLVMRenderPlugin[];
}


export const LLVMExtension: Extension<LLVMIRType> = createLLVMExtension('full');

export default LLVMExtension;
// the linked program has one symbol per name: an exported function that another module also exports is named after its module (LLVM only, the JavaScript output keeps the source names)
ModuleScheduler.registerParsedHook((modulePath, program, modules, target, options) =>
{
    if (target !== CompilationTarget.JavaScript)
        // (`--object` is for C to link: what it exports keeps the name C calls it by)
        qualifyOwnFunctions(program, modulePath, modules, !!(options as { object?: boolean }).object);
});
