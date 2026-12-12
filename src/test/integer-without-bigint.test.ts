import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { wrapInteger } from '../compiler/llvm/numeric-convert.js';
import { exactIntegerText } from '../llvm-adapter/serializer/core-renderer.js';

// The compiler narrows integer constants and writes big integers with no BigInt, which the natively compiled compiler does not
// have: the results must be those of BigInt.
const values = [
    0, 1, -1, 127, 128, 255, 256, -128, -129, 32767, 32768, 65535, 65536,
    2 ** 31 - 1, 2 ** 31, 2 ** 32 - 1, 2 ** 32, -(2 ** 31), -(2 ** 31) - 1,
    2 ** 49, 2 ** 53 - 1, 2 ** 53, 2 ** 53 + 2, -(2 ** 53), 2 ** 60, 2 ** 63, -(2 ** 63), -(2 ** 63) - 4096,
    2 ** 64 - 2048, 2 ** 64, -(2 ** 64), 2 ** 80 + 2 ** 30, 1e21, 1.7976931348623157e308, -1e300,
];
// (a fixed pseudo-random sequence: integers of every magnitude up to 2 ** 75, both signs)
let seed = 12345;
const next = (): number => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
for (let i = 0; i < 2000; i++)
{
    const magnitude = Math.floor(next() * 2 ** 53) * 2 ** Math.max(0, Math.floor(next() * 75) - 53);
    values.push(next() < 0.5 ? -magnitude : magnitude);
}

describe('integer constants without BigInt', () =>
{
    it('wrapInteger keeps the low bits as BigInt.asUintN / asIntN do', () =>
    {
        for (const value of values)
            for (const width of [1, 8, 16, 32, 64])
                for (const signed of [false, true])
                {
                    const expected = Number(signed ? BigInt.asIntN(width, BigInt(value)) : BigInt.asUintN(width, BigInt(value)));
                    assert.equal(wrapInteger(value, width, signed), expected, `${value} to ${signed ? 'i' : 'u'}${width}`);
                }
    });

    it('exactIntegerText writes every digit, as BigInt does', () =>
    {
        for (const value of values)
            assert.equal(exactIntegerText(value), BigInt(value).toString(), String(value));
    });
});
