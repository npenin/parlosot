/**
 * Branded numeric types to prevent mixing i32/f32/f64/ptr without explicit casts.
 * Use TypeScript type assertions when needed: `value as i32`.
 */

declare global
{
    type i32 = number & { readonly __brand: 'i32' };
    type f32 = number & { readonly __brand: 'f32' };
    type f64 = number & { readonly __brand: 'f64' };
    type ptr = number & { readonly __brand: 'ptr' } & { [index: number]: u8 };
    /** a pointer to elements of `T` (for the type checker: the native compiler knows its own); indexing gives the byte */
    type RawPointer<T> = ptr & { readonly __element?: T };
    /** an ECMAScript value held by the runtime; the same bits as `ptr` */
    type JSValue = ptr;
}

export { };
