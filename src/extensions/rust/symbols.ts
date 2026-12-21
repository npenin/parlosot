/** Symbol names: Rust's `v0` mangling, with the crate hash `rustc` gives a crate. */

const mask = (1n << 64n) - 1n;
const rotate = (value: bigint, by: bigint): bigint => ((value << by) | (value >> (64n - by))) & mask;

/** the first half of SipHash-1-3 with a 128-bit result and a zero key: `rustc`'s `StableHasher` */
export function stableHash(bytes: Uint8Array): bigint
{
    let v0 = 0x736f6d6570736575n;
    let v1 = 0x646f72616e646f6dn ^ 0xeen;
    let v2 = 0x6c7967656e657261n;
    let v3 = 0x7465646279746573n;
    const round = (): void =>
    {
        v0 = (v0 + v1) & mask; v2 = (v2 + v3) & mask;
        v1 = rotate(v1, 13n) ^ v0; v3 = rotate(v3, 16n) ^ v2;
        v0 = rotate(v0, 32n);
        v2 = (v2 + v1) & mask; v0 = (v0 + v3) & mask;
        v1 = rotate(v1, 17n) ^ v2; v3 = rotate(v3, 21n) ^ v0;
        v2 = rotate(v2, 32n);
    };
    const word = (start: number, end: number): bigint =>
    {
        let value = 0n;
        for (let index = start; index < end; index++)
            value |= BigInt(bytes[index]!) << BigInt(8 * (index - start));
        return value;
    };
    const compress = (value: bigint): void =>
    {
        v3 ^= value;
        round();
        v0 ^= value;
    };
    const whole = bytes.length - bytes.length % 8;
    for (let index = 0; index < whole; index += 8)
        compress(word(index, index + 8));
    compress(word(whole, bytes.length) | BigInt(bytes.length & 0xff) << 56n);
    v2 ^= 0xeen;
    round(); round(); round();
    return (v0 ^ v1 ^ v2 ^ v3) & mask;
}

const digits = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** a number in base 62 as `v0` writes it: `_` is 0, `0_` is 1, `1_` is 2 */
function base62(value: bigint): string
{
    if (value === 0n)
        return '_';
    let rest = value - 1n;
    let text = '';
    do
    {
        text = digits[Number(rest % 62n)] + text;
        rest /= 62n;
    } while (rest > 0n);
    return `${text}_`;
}

export const mangledIdentifier = (name: string): string => `${name.length}${/^[0-9_]/.test(name) ? '_' : ''}${name}`;

/** the path of an executable's crate: `Cs<hash>_<name>` */
export function cratePath(name: string, rustcVersion: string): string
{
    // the name ends with 0xff (how `str` hashes itself); the crate is compiled without `-C metadata`
    const hash = stableHash(Buffer.concat([Buffer.from(name), Buffer.from([0xff]), Buffer.from('metadata'), Buffer.from('exe'), Buffer.from(rustcVersion)]));
    return `Cs${base62(hash - 1n)}${mangledIdentifier(name)}`;
}

/** a function at `path` in a crate: `_RNv` and the modules, inside out */
export function functionSymbol(crate: string, ...path: string[]): string
{
    const modules = path.slice(0, -1);
    return `_RNv${'Nt'.repeat(modules.length)}${crate}${path.map(mangledIdentifier).join('')}`;
}

/** one step of the path of an item: a module (`t`) or a value (`v`), and how many of the same name come before it */
export interface PathElement { namespace: 't' | 'v'; name: string; index: number }

/** the symbol of an item; `shared` for one each crate that uses it has a copy of (`#[inline]`): it names that crate too */
export function mangledPath(crate: string, path: PathElement[], shared = false): string
{
    const kinds = path.toReversed().map(element => `N${element.namespace}`).join('');
    const names = path.map(({ name, index }) => (index ? `s${base62(BigInt(index - 1))}` : '') + mangledIdentifier(name)).join('');
    // (the crate again: `B` and where it is written)
    return `_R${kinds}${crate}${names}${shared ? `B${base62(BigInt(kinds.length))}` : ''}`;
}
