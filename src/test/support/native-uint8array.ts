// The runtime's `Uint8Array` (uint8array.tsn) has methods the JavaScript one lacks, which `string.ts` uses to read a string's bytes and to
// grow one in place. Tests that run `string.ts` under Node get them here: the address of the bytes is an array over the whole ArrayBuffer
// (the same object for every array over it, and what a `ptr` is indexed by), `view` is another array over it.
const prototype = Uint8Array.prototype as unknown as { address?: () => unknown; view?: (length: number) => Uint8Array; over?: (data: Uint8Array, length: number) => Uint8Array };
const roots = new WeakMap<ArrayBufferLike, Uint8Array>();
prototype.address ??= function (this: Uint8Array)
{
    let root = roots.get(this.buffer);
    if (!root)
        roots.set(this.buffer, root = new Uint8Array(this.buffer));
    return root;
};
prototype.view ??= function (this: Uint8Array, length: number) { return new Uint8Array(this.buffer, this.byteOffset, length); };
// (`ECMAScriptString.alloc` and `over` make a string in one raw block, which only the native runtime has: here, arrays)
import { ECMAScriptString } from '../../compiler/plugins/ecmascript-base/string.js';
const made = ECMAScriptString as unknown as {
    alloc: (bytes: number, chars: number) => ECMAScriptString;
    over: (data: Uint8Array, bytes: number, chars: number) => ECMAScriptString;
};
made.alloc = (bytes, chars) => new ECMAScriptString(new Uint8Array(bytes), chars as u32);
made.over = (data, bytes, chars) => new ECMAScriptString((data as unknown as Uint8Array).subarray(0, bytes), chars as u32);
prototype.over ??= function (this: Uint8Array, data: Uint8Array, length: number) { return data.subarray(0, length); };
