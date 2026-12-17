///<reference path="../../../llvm.d.ts" />

'use native';

import { Math } from './number.js'
// where the last position conversion in a long non-ASCII string stopped (`byteOffset`, `charIndex`)
let cursorData: ptr = undefined as unknown as ptr;
let cursorCharacter = 0 as u32;
let cursorByte = 0 as u32;

// The block the latest long concatenation wrote into, and how much of it is used. A string over its start that ends where the use ends
// is extended in place by the next concatenation (`text += piece` in a loop then copies each piece once, not the whole text each time).
let appendBlock: Uint8Array | undefined;
let appendCapacity = 0 as u32;
let appendUsed = 0 as u32;

// ECMAScript-like String class - pure algorithmic implementation (compilable to LLVM)
export class ECMAScriptString
{
    // no header: a string is told from other objects by the tag of the slot it sits in (value.tsn)
    // (not `readonly`: `alloc` fills a block it made)
    private strLength: u32;
    public byteLength: u32;
    public data: ptr;

    // (the bytes are read from `input` and stay where they are: the wrapper itself is not kept)
    constructor(input: Uint8Array, strLength: u32 = 0 as u32)
    {
        this.data = input.address();
        this.byteLength = input.length as u32;
        this.strLength = strLength === 0 as u32 ? this.computeUnicodeLength() as u32 : strLength;
    }

    /**
     * a string of `bytes` bytes (zeroed, to be written with `store` / `put`) and `chars` characters, in ONE block: the 16 bytes of the object, the
     * bytes, then a NUL. `data` points inside the block. `calloc(n, 1)` is the collector's atomic allocation (nothing in it is scanned: the
     * only pointer it holds points into itself), and a pointer to any byte of the block (a view of the text) keeps all of it.
     * Making a string from a `Uint8Array` costs four allocations (the array, its buffer, the bytes, the object): this one.
     */
    static alloc(bytes: u32, chars: u32): ECMAScriptString
    {
        const block = ArrayBuffer.zeroed((bytes + 17 as u32) as u32, 1 as u32);
        const text = block as unknown as ECMAScriptString;
        text.data = ((block as unknown as RawPointer<u8>) + (16 as u32)) as unknown as ptr;
        text.byteLength = bytes;
        text.strLength = chars;
        return text;
    }

    /** a string of the first `length` bytes of `source` (a C string, a buffer), counted as the constructor does */
    static fromBytes(source: ptr, length: u32): ECMAScriptString
    {
        const text = ECMAScriptString.alloc(length, 0 as u32);
        text.put(0 as u32, source, 0 as u32, length);
        text.strLength = text.computeUnicodeLength();
        return text;
    }

    /** a string over bytes that live elsewhere (the room of a long concatenation): the object alone (scanned: it points to the block) */
    static over(data: ptr, bytes: u32, chars: u32): ECMAScriptString
    {
        const text = ArrayBuffer.zeroed(1 as u32, 16 as u32) as unknown as ECMAScriptString;
        text.data = data;
        text.byteLength = bytes;
        text.strLength = chars;
        return text;
    }

    /** the address of this object itself, to keep it in a table of raw pointers (a cast of a string to `ptr` gives its text, one through `unknown` boxes it) */
    rawAddress(): ptr
    {
        return this as unknown as ptr;
    }

    /** writes byte `at` of a string made by `alloc` (not checked) */
    store(at: u32, value: u32): void
    {
        (this.data as unknown as RawPointer<u8>)[at] = value as unknown as u8;
    }

    /** writes `count` bytes of `from`, read from its byte `start`, into this string made by `alloc`, from byte `at` on (not checked) */
    put(at: u32, from: ptr, start: u32, count: u32): void
    {
        const out = this.data as unknown as RawPointer<u8>;
        const source = from as unknown as RawPointer<u8>;
        for (let i = 0 as u32; i < count; i++)
            out[at + i] = source[start + i] as u8;
    }

    /** the bytes as an array (a view over them, made at each call: code that walks a string should read `data` and `byteLength`) */
    public get buffer(): Uint8Array
    {
        return new Uint8Array(0 as u32).over(this.data, this.byteLength);
    }

    public get length(): u32
    {
        return this.strLength;
    }

    private computeUnicodeLength(): u32
    {
        let length = 0 as u32;
        for (let i = 0 as u32; i < this.byteLength; i++)
        {
            const byte = (this.data[i] ?? 0);
            if (byte === 0)
            {
                break;
            }
            if ((byte & 0xC0) !== 0x80)
                length++;
        }
        return length;
    }

    // Positions in the API count characters (code points), the buffer holds UTF-8 bytes: these two convert.
    // They walk from where the previous conversion in the same long string stopped, so that reading it in order is linear.
    /** the byte where character `index` starts; the end of the buffer past the last character */
    byteOffset(index: u32): u32
    {
        const size = this.byteLength as u32;
        if (index >= this.strLength)
            return size;
        // ASCII only: characters are bytes
        if (this.strLength === size)
            return index;
        let character = 0 as u32;
        let offset = 0 as u32;
        if (cursorData === this.data && (cursorCharacter <= index || cursorCharacter - index < index))
        {
            character = cursorCharacter;
            offset = cursorByte;
        }
        while (character < index && offset < size)
        {
            offset++;
            while (offset < size && (((this.data[offset] ?? 0)) & 0xC0) === 0x80)
                offset++;
            character++;
        }
        while (character > index)
        {
            offset--;
            while (offset > 0 && (((this.data[offset] ?? 0)) & 0xC0) === 0x80)
                offset--;
            character--;
        }
        this.remember(character, offset);
        return offset;
    }

    /** the number of characters before byte `offset` */
    charIndex(offset: u32): u32
    {
        const size = this.byteLength as u32;
        if (this.strLength === size)
            return offset;
        let characters = 0 as u32;
        let at = 0 as u32;
        if (cursorData === this.data && (cursorByte <= offset || cursorByte - offset < offset))
        {
            characters = cursorCharacter;
            at = cursorByte;
        }
        while (at < offset)
        {
            if ((((this.data[at] ?? 0)) & 0xC0) !== 0x80)
                characters++;
            at++;
        }
        while (at > offset)
        {
            at--;
            if ((((this.data[at] ?? 0)) & 0xC0) !== 0x80)
                characters--;
        }
        if (at >= size || (((this.data[at] ?? 0)) & 0xC0) !== 0x80)
            this.remember(characters, at);
        return characters;
    }

    // short strings are cheap to walk, and would only evict the long one being read
    private remember(character: u32, offset: u32): void
    {
        if ((this.byteLength as u32) < 256)
            return;
        cursorData = this.data;
        cursorCharacter = character;
        cursorByte = offset;
    }

    /** whether all the bytes of `needle` are found at byte `offset` */
    private matchesAt(needle: ECMAScriptString, offset: u32): boolean
    {
        const size = needle.byteLength as u32;
        if (offset + size > (this.byteLength as u32))
            return false;
        for (let i = 0 as u32; i < size; i++)
        {
            if (((this.data[offset + i] ?? 0)) !== ((needle.data[i] ?? 0)))
                return false;
        }
        return true;
    }

    /** the bytes from `from` up to `to`, which must be character boundaries */
    byteRange(from: u32, to: u32): ECMAScriptString
    {
        // (counted here: a `\0` inside is a character, which the length read from a bare buffer would stop at)
        let characters = 0 as u32;
        const end = to < (this.byteLength as u32) ? to : this.byteLength as u32;
        for (let i = from; i < end; i++)
        {
            if ((((this.data[i] ?? 0)) & 0xC0) !== 0x80)
                characters++;
        }
        const start = from < (this.byteLength as u32) ? from : this.byteLength as u32;
        const size = (end > start ? end - start : 0) as u32;
        const result = ECMAScriptString.alloc(size, characters);
        result.put(0 as u32, this.data, start, size);
        // an empty range is the empty string, which is counted from its bytes
        if (characters === 0)
            result.strLength = result.computeUnicodeLength();
        return result;
    }

    // the characters from `start` up to `end`; empty when `end` is not after `start`
    private createSubstring(start: u32, end: u32): ECMAScriptString
    {
        const from = this.byteOffset(start);
        const to = this.byteOffset(end);
        return this.byteRange(from, to > from ? to : from);
    }

    private static copyInto(target: Uint8Array, targetStart: u32, source: ECMAScriptString): void
    {
        for (let i = 0 as u32; i < source.byteLength; i++)
        {
            target[targetStart + i] = (source.data[i] ?? 0);
        }
    }

    /** an argument left out (plain JavaScript) or `undefined` arrives as no string at all: it reads as the text `undefined` */
    static text(value: ECMAScriptString): ECMAScriptString
    {
        if (value === undefined)
            return "undefined" as unknown as ECMAScriptString;
        return value;
    }

    // (a `number`: an index left out is NaN, which is position 0, and stays apart from -1, which is out of range)
    charAt(index: number): ECMAScriptString
    {
        const at = index !== index ? 0 : index;
        if (at < 0 || at >= this.strLength)
        {
            return ECMAScriptString.alloc(0 as u32, 0 as u32);
        }
        return this.createSubstring(at as u32, (at + 1) as u32);
    }

    // the code point at character `index`; NaN when out of range. Positions count code points, so a character
    // outside the BMP is one position here (JavaScript reports its two surrogates).
    charCodeAt(position: number): number
    {
        const index = position !== position ? 0 : position;
        if (index < 0 || index >= this.strLength)
        {
            // the global `NaN` is not in scope in the runtime
            const notANumber: number = 0 / 0;
            return notANumber;
        }
        return this.codePointAt(index);
    }

    // the code point at character `index` (decoded from UTF-8); -1 when out of range (JS: undefined)
    codePointAt(position: number): number
    {
        const index = position !== position ? 0 : position;
        if (index < 0 || index >= this.strLength)
            return 0 - 1;

        const i = this.byteOffset(index as u32);
        if (i >= (this.byteLength as u32))
            return 0 - 1;
        const lead = (this.data[i] ?? 0) as u32;
        let size = 1 as u32;
        if (lead >= 240) size = 4 as u32;
        else if (lead >= 224) size = 3 as u32;
        else if (lead >= 192) size = 2 as u32;
        let value = lead as u32;
        if (size === 2) value = (lead & 31) as u32;
        else if (size === 3) value = (lead & 15) as u32;
        else if (size === 4) value = (lead & 7) as u32;
        for (let k = 1 as u32; k < size; k++)
            value = (value * 64 + (((this.data[i + k] ?? 0) as u32) & 63)) as u32;
        return value as number;
    }

    // a position counted from the end when negative, kept within the string
    private relativePosition(position: number): u32
    {
        const length = this.strLength as number;
        // (`if`s, not `Math.min` / `Math.max`: those take a list, built at each call)
        if (position < 0)
            return (length + position > 0 ? length + position : 0) as u32;
        return (position < length ? position : length) as u32;
    }

    slice(start: number = 0, end?: number): ECMAScriptString
    {
        return this.createSubstring(this.relativePosition(start), this.relativePosition(end ?? (this.strLength as number)));
    }

    substring(start: number, end?: number): ECMAScriptString
    {
        const length = this.strLength as number;
        const last = end ?? length;
        if (start !== start) start = 0;
        const s = (start < 0 ? 0 : start > length ? length : start) as u32;
        const e = (last < 0 ? 0 : last > length ? length : last) as u32;

        // substring swaps if start > end
        return this.createSubstring(s < e ? s : e, s < e ? e : s);
    }

    concat(...others: ECMAScriptString[]): ECMAScriptString
    {
        let result: ECMAScriptString = this;
        for (const other of others)
            result = ECMAScriptString.concat(result, other);
        return result;
    }

    /** `if (s)`: neither absent nor empty */
    /** `String.fromCharCode` */
    static fromCharCode(code: number): ECMAScriptString
    {
        const cp = code as u32;
        let size = 1 as u32;
        if (cp >= 128) { size = 2 as u32; }
        if (cp >= 2048) { size = 3 as u32; }
        if (cp >= 65536) { size = 4 as u32; }
        const buffer = ECMAScriptString.alloc(size, 1 as u32);
        if (size === 1)
        {
            buffer.store(0 as u32, cp);
        }
        else
        {
            // continuation bytes, filled from the end
            let rest = cp;
            let at = size;
            while (at > 1)
            {
                at--;
                buffer.store(at, (128 + rest % 64) as u32);
                rest = (rest / 64) as u32;
            }
            let lead = 192;
            if (size === 3) { lead = 224; }
            if (size === 4) { lead = 240; }
            buffer.store(0 as u32, (lead + rest) as u32);
        }
        return buffer;
    }

    /** `String.fromCodePoint` */
    static fromCodePoint(code: number): ECMAScriptString
    {
        return ECMAScriptString.fromCharCode(code);
    }

    static __truthy(value: ECMAScriptString): boolean
    {
        return value !== undefined && value.length > 0;
    }

    /** `a === b`: value equality (what `===` on strings lowers to). */
    static equals(left: ECMAScriptString, right: ECMAScriptString): boolean
    {
        // an optional string (`string | undefined`) compared to `undefined` also lands here
        if (left === undefined)
            return right === undefined;
        if (right === undefined)
            return false;
        return left.matches(right);
    }

    /** `a !== b` */
    static notEquals(left: ECMAScriptString, right: ECMAScriptString): boolean
    {
        if (left === undefined)
            return right !== undefined;
        if (right === undefined)
            return true;
        return !left.matches(right);
    }

    /** the order of the default `sort()`: by code point (UTF-8 bytes keep it) */
    static compare(left: ECMAScriptString, right: ECMAScriptString): number
    {
        const a = left.byteLength;
        const b = right.byteLength;
        for (let i = 0 as u32; i < a && i < b; i++)
        {
            const x = (left.data[i] ?? 0);
            const y = (right.data[i] ?? 0);
            if (x !== y)
                return x < y ? -1 : 1;
        }
        return a === b ? 0 : a < b ? -1 : 1;
    }

    /** `a < b`, `a > b`, `a <= b` and `a >= b` */
    static lessThan(left: ECMAScriptString, right: ECMAScriptString): boolean
    {
        return ECMAScriptString.compare(left, right) < 0;
    }

    static greaterThan(left: ECMAScriptString, right: ECMAScriptString): boolean
    {
        return ECMAScriptString.compare(left, right) > 0;
    }

    static lessOrEqual(left: ECMAScriptString, right: ECMAScriptString): boolean
    {
        return ECMAScriptString.compare(left, right) <= 0;
    }

    static greaterOrEqual(left: ECMAScriptString, right: ECMAScriptString): boolean
    {
        return ECMAScriptString.compare(left, right) >= 0;
    }

    /** `concat(left, right)`: what `a + b` calls, without the array of a rest parameter and without a second list of the parts */
    static concat2(left: ECMAScriptString, right: ECMAScriptString): ECMAScriptString
    {
        // an absent operand (`"x" + undefined`) reads as the text `undefined`, like in JavaScript
        if (left === undefined)
            left = "undefined" as unknown as ECMAScriptString;
        if (right === undefined)
            right = "undefined" as unknown as ECMAScriptString;
        const leftBytes = left.byteLength as u32;
        const totalBytes = (leftBytes + (right.byteLength as u32)) as u32;
        const totalLength = ((left.strLength as u32) + (right.strLength as u32)) as u32;

        if (appendBlock !== undefined && leftBytes >= (256 as u32) && leftBytes === appendUsed
            && left.data === appendBlock.address() && totalBytes <= appendCapacity)
        {
            // the bytes of `left` are already in place, and nothing else was written after them
            ECMAScriptString.copyInto(appendBlock, leftBytes, right);
            appendUsed = totalBytes;
            return ECMAScriptString.over(appendBlock.address(), totalBytes, totalLength);
        }

        // a long result gets room to grow
        if (totalBytes >= (256 as u32))
        {
            const capacity = (totalBytes + totalBytes / (2 as u32)) as u32;
            const block = new Uint8Array(capacity);
            ECMAScriptString.copyInto(block, 0 as u32, left);
            ECMAScriptString.copyInto(block, leftBytes, right);
            appendBlock = block;
            appendCapacity = capacity;
            appendUsed = totalBytes;
            return ECMAScriptString.over(block.address(), totalBytes, totalLength);
        }

        const result = ECMAScriptString.alloc(totalBytes, totalLength);
        result.put(0 as u32, left.data, 0 as u32, leftBytes);
        result.put(leftBytes, right.data, 0 as u32, right.byteLength);
        return result;
    }

    static concat(...others: ECMAScriptString[]): ECMAScriptString
    {
        if (others.length === 0)
        {
            return ECMAScriptString.alloc(0 as u32, 0 as u32);
        }

        // Bytes (UTF-8) and characters are counted separately: the buffer is sized in bytes.
        let totalBytes = 0 as u32;
        let totalLength = 0 as u32;

        // an absent operand (`"x" + undefined`) reads as the text `undefined`, like in JavaScript
        const parts: ECMAScriptString[] = [];
        for (const other of others)
        {
            if (other === undefined)
                parts.push("undefined" as unknown as ECMAScriptString);
            else
                parts.push(other);
        }

        for (const other of parts)
        {
            totalBytes = totalBytes + other.byteLength as u32;
            totalLength = totalLength + other.strLength as u32;
        }

        const first = parts[0]!;
        if (appendBlock !== undefined && first.byteLength >= (256 as u32) && first.byteLength === appendUsed
            && first.data === appendBlock.address() && totalBytes <= appendCapacity)
        {
            // the bytes of `first` are already in place, and nothing else was written after them
            let position: u32 = first.byteLength as u32;
            for (let i = 1; i < parts.length; i++)
            {
                const part = parts[i]!;
                ECMAScriptString.copyInto(appendBlock, position, part);
                position = position + part.byteLength as u32;
            }
            appendUsed = totalBytes;
            return ECMAScriptString.over(appendBlock.address(), totalBytes, totalLength);
        }

        // a long result gets room to grow
        if (totalBytes >= (256 as u32))
        {
            const capacity = (totalBytes + totalBytes / (2 as u32)) as u32;
            const block = new Uint8Array(capacity);
            let position = 0 as u32;
            for (const value of parts)
            {
                ECMAScriptString.copyInto(block, position, value);
                position = position + value.byteLength as u32;
            }
            appendBlock = block;
            appendCapacity = capacity;
            appendUsed = totalBytes;
            return ECMAScriptString.over(block.address(), totalBytes, totalLength);
        }

        const result = ECMAScriptString.alloc(totalBytes, totalLength);
        let writeIndex = 0 as u32;

        for (const value of parts)
        {
            result.put(writeIndex, value.data, 0 as u32, value.byteLength);
            writeIndex = writeIndex + value.byteLength as u32;
        }

        return result;
    }

    // Pure algorithmic indexOf - compilable to LLVM
    // UTF-8 is self-synchronizing: a byte match is always on a character boundary
    indexOf(needle: ECMAScriptString, fromIndex: u32 = 0 as u32): u32
    {
        needle = ECMAScriptString.text(needle);
        let startPos = fromIndex;
        if (startPos < 0) startPos = 0 as u32;
        if (startPos > this.strLength) startPos = this.strLength;

        const size = this.byteLength as u32;
        const needleSize = needle.byteLength as u32;
        if (needleSize === 0) return startPos as unknown as u32;

        for (let i = this.byteOffset(startPos); i + needleSize <= size; i++)
        {
            if (this.matchesAt(needle, i)) return this.charIndex(i);
        }
        return -1 as u32;
    }

    // Pure algorithmic lastIndexOf - compilable to LLVM
    lastIndexOf(searchString: ECMAScriptString, fromIndex: u32 = this.strLength): u32
    {
        searchString = ECMAScriptString.text(searchString);
        const size = this.byteLength as u32;
        const needleSize = searchString.byteLength as u32;
        if (needleSize === 0) return (fromIndex < this.strLength ? fromIndex : this.strLength) as u32;

        if (needleSize > size) return -1 as u32;
        const from = this.byteOffset(fromIndex);
        const startPos = (from < size - needleSize ? from : size - needleSize) as u32;
        // `i` is unsigned: count `k = i + 1` down to 1 instead of testing `i >= 0`
        for (let k = (startPos + 1) as u32; k > 0; k--)
        {
            const i = (k - 1) as u32;
            if (this.matchesAt(searchString, i)) return this.charIndex(i);
        }
        return -1 as u32;
    }

    // Pure algorithmic includes - compilable to LLVM
    includes(searchString: ECMAScriptString, position: u32 = 0 as u32): boolean
    {
        return this.indexOf(searchString, position) !== -1;
    }

    // Pure algorithmic startsWith - compilable to LLVM
    startsWith(searchString: ECMAScriptString, position: u32 = 0 as u32): boolean
    {
        searchString = ECMAScriptString.text(searchString);
        let pos = position;
        if (pos < 0) pos = 0 as u32;
        if (pos > this.strLength) return searchString.byteLength === 0;

        return this.matchesAt(searchString, this.byteOffset(pos));
    }

    // Pure algorithmic endsWith - compilable to LLVM
    endsWith(searchString: ECMAScriptString, endPosition: u32 = this.strLength): boolean
    {
        searchString = ECMAScriptString.text(searchString);
        const end = this.byteOffset((endPosition < this.strLength ? endPosition : this.strLength) as u32);
        const size = searchString.byteLength as u32;

        if (end < size) return false;

        return this.matchesAt(searchString, (end - size) as u32);
    }

    // Pure algorithmic repeat - compilable to LLVM
    repeat(times: number): ECMAScriptString
    {
        // (a `number`: left out it is NaN, which is 0, and stays apart from a negative count)
        const count = (times !== times ? 0 : times) as u32;
        if (count === 0)
        {
            return ECMAScriptString.alloc(0 as u32, 0 as u32);
        }

        const size = this.byteLength as u32;
        const result = ECMAScriptString.alloc((size * count) as u32, (this.strLength * count) as u32);
        for (let i = 0 as u32; i < count; i++)
        {
            result.put((i * size) as u32, this.data, 0 as u32, size);
        }
        return result;
    }

    // Pure algorithmic toLowerCase - compilable to LLVM
    toLowerCase(): ECMAScriptString
    {
        // only ASCII letters change case; the bytes of other characters are copied
        const result = ECMAScriptString.alloc(this.byteLength as u32, this.strLength);
        for (let i = 0 as u32; i < this.byteLength; i++)
        {
            const code = (this.data[i] ?? 0);
            const byte = code !== undefined ? code : 0;
            // A-Z are 65-90, convert to a-z (97-122)
            if (byte >= 65 && byte <= 90)
            {
                result.store(i, (byte + 32) as u32);
            } else
            {
                result.store(i, byte as u32);
            }
        }
        return result;
    }

    // Pure algorithmic toUpperCase - compilable to LLVM
    toUpperCase(): ECMAScriptString
    {
        // only ASCII letters change case; the bytes of other characters are copied
        const result = ECMAScriptString.alloc(this.byteLength as u32, this.strLength);
        for (let i = 0 as u32; i < this.byteLength; i++)
        {
            const byte = (this.data[i] ?? 0);
            // a-z are 97-122, convert to A-Z (65-90)
            if (byte >= 97 && byte <= 122)
            {
                result.store(i, (byte - 32) as u32);
            } else
            {
                result.store(i, byte as u32);
            }
        }
        return result;
    }

    // Pure algorithmic trim - compilable to LLVM
    toString(): ECMAScriptString
    {
        return this;
    }

    trim(): ECMAScriptString
    {
        return this.trimStart().trimEnd();
    }

    // Pure algorithmic trimStart - compilable to LLVM
    trimStart(): ECMAScriptString
    {
        // whitespace is ASCII, so bytes can be tested one by one
        const size = this.byteLength as u32;
        let start = 0 as u32;
        while (start < size && this.isWhitespace((this.data[start] ?? 0)))
        {
            start++;
        }
        return this.byteRange(start, size);
    }

    // Pure algorithmic trimEnd - compilable to LLVM
    trimEnd(): ECMAScriptString
    {
        let end = this.byteLength as u32;
        while (end > 0 && this.isWhitespace((this.data[end - 1] ?? 0)))
        {
            end--;
        }
        return this.byteRange(0 as u32, end);
    }

    // Check if byte is whitespace - compilable to LLVM
    private isWhitespace(code: number): boolean
    {
        return code === 32 || code === 9 || code === 10 || code === 13; // space, tab, LF, CR
    }

    // Pure algorithmic split - compilable to LLVM
    split(separator?: ECMAScriptString, limit?: u32): ECMAScriptString[]
    {
        if (separator === undefined)
        {
            return [this];
        }

        if (separator.byteLength === 0)
        {
            const result: ECMAScriptString[] = [];
            for (let i = 0 as u32; i < this.strLength; i++)
            {
                result.push(this.charAt(i));
                if (limit !== (-1 as u32) && (result.length as u32) >= (limit as u32))
                {
                    break;
                }
            }
            return result;
        }

        const result: ECMAScriptString[] = [];
        const size = this.byteLength as u32;
        const sepSize = separator.byteLength as u32;
        let currentStart = 0 as u32;

        for (let i = 0 as u32; i + sepSize <= size; i++)
        {
            if (this.matchesAt(separator, i))
            {
                const part = this.byteRange(currentStart, i);
                result.push(part);
                i = (i + sepSize - 1) as u32;
                currentStart = i + 1 as u32;

                if (limit !== (-1 as u32) && result.length as u32 >= (limit as u32))
                {
                    return result;
                }
            }
        }

        const lastPart = this.byteRange(currentStart, size);
        result.push(lastPart);

        if (limit !== (-1 as u32) && (result.length as u32) > (limit as u32))
        {
            const limited: ECMAScriptString[] = [];
            for (let i = 0 as u32; i < (limit as u32); i++)
                limited.push(result[i] as ECMAScriptString);
            return limited;
        }
        return result;
    }
    matches(arg0: ECMAScriptString): boolean
    {
        return this.byteLength === arg0.byteLength && this.matchesAt(arg0, 0 as u32);
    }

    // Pure algorithmic padStart - compilable to LLVM
    padStart(targetLength: u32, padString: ECMAScriptString = " " as unknown as ECMAScriptString): ECMAScriptString
    {
        // (-1: left out)
        if (targetLength === (-1 as u32) || targetLength <= this.strLength || padString.strLength === 0)
        {
            return this;
        }

        return ECMAScriptString.concat(this.padding((targetLength - this.strLength) as u32, padString), this);
    }

    // Pure algorithmic padEnd - compilable to LLVM
    padEnd(targetLength: u32, padString: ECMAScriptString = " " as unknown as ECMAScriptString): ECMAScriptString
    {
        if (targetLength === (-1 as u32) || targetLength <= this.strLength || padString.strLength === 0)
        {
            return this;
        }

        return ECMAScriptString.concat(this, this.padding((targetLength - this.strLength) as u32, padString));
    }

    /** `length` characters made of `padString` repeated, the last copy cut short */
    private padding(length: u32, padString: ECMAScriptString): ECMAScriptString
    {
        let count = 1 as u32;
        while (count * padString.strLength < length)
            count++;
        return padString.repeat(count).substring(0 as u32, length);
    }

    // Modern at() method - compilable to LLVM
    at(index: number): ECMAScriptString
    {
        const position = index < 0 ? (this.strLength as number) + index : index;
        if (position < 0)
            return ECMAScriptString.alloc(0 as u32, 0 as u32);
        return this.charAt(position as u32);
    }

    // Pure algorithmic replace (first occurrence) - compilable to LLVM
    replace(searchValue: ECMAScriptString, replaceValue: ECMAScriptString): ECMAScriptString
    {
        searchValue = ECMAScriptString.text(searchValue);
        replaceValue = ECMAScriptString.text(replaceValue);
        const index = this.indexOf(searchValue);
        if (index === -1)
        {
            return this;
        }

        const before = this.createSubstring(0 as u32, index as unknown as u32);
        const after = this.createSubstring(index + searchValue.strLength as u32, this.strLength);

        return ECMAScriptString.concat(before, replaceValue, after);
    }

    // Pure algorithmic replaceAll - compilable to LLVM
    replaceAll(searchValue: ECMAScriptString, replaceValue: ECMAScriptString): ECMAScriptString
    {
        searchValue = ECMAScriptString.text(searchValue);
        replaceValue = ECMAScriptString.text(replaceValue);
        if (searchValue.strLength === 0)
        {
            return this;
        }

        const parts = this.split(searchValue);
        if (parts.length === 0)
        {
            return ECMAScriptString.alloc(0 as u32, 0 as u32);
        }

        let result = parts[0]!;
        for (let i = 1 as u32; i < (parts.length as u32); i++)
        {
            result = ECMAScriptString.concat(result, replaceValue, parts[i]!);
        }

        return result;
    }
}