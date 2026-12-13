/**
 * Type definitions for the libc standard library module.
 * Provides TypeScript typings for the compiler to recognize std:libc imports.
 */

declare module 'std:libc' {
    export type cstring = string & { _brand: 'c' };
    /** the handle `fopen` gives: only passed back to C */
    export type FILE = { readonly __handle: 'FILE' };

    // Console I/O
    export function printf(format: string, ...args: any[]): u32;
    export function fprintf(stream: ptr, format: string, ...args: any[]): u32;
    export function puts(s: cstring): u32;
    export function putchar(c: u32): u32;

    // File I/O
    export function fopen(filename: string, mode: string): ptr;
    export function fclose(stream: ptr): u32;
    export function fread(buffer: ptr, size: u32, nmemb: u32, stream: ptr): u32;
    export function fwrite(buffer: ptr, size: u32, nmemb: u32, stream: ptr): u32;
    export function fgetc(stream: ptr): u32;
    export function fputc(c: u32, stream: ptr): u32;
    export function fgets(s: ptr, size: u32, stream: ptr): ptr;
    export function fputs(s: string, stream: ptr): u32;

    // Standard streams
    export const stdin: ptr;
    export const stdout: ptr;
    export const stderr: ptr;

    // Input
    export function getchar(): u32;
    export function scanf(format: string, ...args: ptr[]): u32;
    export function gets(s: ptr): ptr;

    // Memory
    export function malloc(size: u32): any;
    export function calloc(nmemb: u32, size: u32): ptr;
    export function realloc(p: ptr, size: u32): ptr;
    export function free(p: ptr): void;

    // String operations
    export function strlen(s: string): u32;
    export function strlen(s: ptr): u32;
    export function strcmp(a: ptr, b: ptr): i32;
    export function memcpy(dest: ptr, src: ptr, n: u32): ptr;
    export function strcpy(dest: ptr, src: string): ptr;
    export function strcat(dest: ptr, src: string): ptr;
    export function strcmp(s1: string, s2: string): u32;

    // Process control
    export function exit(status: u32): void;
    export function abort(): void;
    export function longjmp(env: ptr, value: u32): void;

    // Math
    export function sqrt(x: f64): f64;
    export function pow(x: f64, y: f64): f64;
    export function sin(x: f64): f64;
    export function cos(x: f64): f64;
    export function abs(n: u32): u32;
}

/**
 * The unsafe door to C, as Go's `unsafe` package: C hands a callback a `Pointer`, which is neither indexed nor offset. `slice` views the
 * `length` elements it points at; the length is the code's word, which nothing checks.
 */
declare module 'std:unsafe' {
    export type Pointer = { readonly __handle: 'Pointer' };
    export function slice<T>(view: new (length: number) => T, pointer: Pointer, length: number): T;
}
