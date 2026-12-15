declare module globalThis
{
    export type i8 = number & { readonly __brand: "i8" };

    export type u32 = number & { readonly __brand: "i32" };
    export type i64 = bigint & { readonly __brand: "i64" };

    export type f32 = number & { readonly __brand: "f32" };
    export type f64 = number & { readonly __brand: "f64" };

    export type u8 = number & { readonly __brand: "u8" };
    export type u32 = number & { readonly __brand: "u32" };
    export type u64 = bigint & { readonly __brand: "u64" };

    /** the bits of `value` seen as a `T` of the same size (`number` and `u64`, `u64` and `ptr` ...): no conversion */
    export function bitcast<T, U = unknown>(value: U): T;
}
// the runtime's `Uint8Array` (`TypedArray<u8>`, typed-array.tsn) has three methods the library type lacks
interface Uint8Array
{
    address(): ptr;
    view(length: u32): Uint8Array;
    over(data: ptr, length: u32): Uint8Array;
}
interface ArrayBufferConstructor
{
    zeroed(count: u32, size: u32): ptr;
}
