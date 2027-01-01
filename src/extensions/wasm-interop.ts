/**
 * Wasm Interop Extension
 *
 * `@wasmInterop("env") function dd_send(call: GuestCall, ptr: u32, len: i32): void { ... }` makes a function a wasm3 host
 * import; `wasmImports("env", module);` links them. Needs the decorators extension (it owns `@`), loaded before this one.
 * See INTEROP_PLAN.md.
 */

import type { Extension } from '../core/extension-loader/extension-loader.js';
import { WasmImportsPlugin } from '../compiler/plugins/wasm-interop/wasm-interop.js';

export const WasmInteropExtension: Extension<any> = {
    metadata: {
        name: 'wasm-interop',
        version: '1.0.0',
        description: '@wasmInterop host imports for wasm3 and wasmImports(module, runtimeModule)',
    },
    plugins: [new WasmImportsPlugin()],
};

export default WasmInteropExtension;
