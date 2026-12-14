import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

const source = `interface Kind { name: string }
interface Op { op: string, args: string[], type: Kind }
interface Module { code: Op[], types: Map<string, Kind>, names: Set<string> }
export function main(): i32
{
    const kind: Kind = { name: 'a' };
    const original: Module = { code: [{ op: 'load', args: ['x'], type: kind }], types: new Map<string, Kind>([['a', kind]]), names: new Set<string>(['n']) };
    const copy = structuredClone(original);
    copy.code[0]!.op = 'store';
    copy.code[0]!.type.name = 'b';
    copy.code.push({ op: 'ret', args: [], type: kind });
    copy.names.add('m');
    console.log(original.code[0]!.op, original.code.length, kind.name, original.names.size);
    console.log(copy.code[0]!.op, copy.code.length, copy.types.get('a')!.name, copy.names.size);
    return 0 as i32;
}
`;

describe('structuredClone natively', () =>
{
    it('copies deeply, keeping what is shared shared', () =>
    {
        assert.equal(runProgram(source).trim(), 'load 1 a 1\nstore 2 b 2');
    });
});
