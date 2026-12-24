import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { substituteTypeParams } from '../compiler/semantic/plugins/type-inference/_type-match.js';
import { numberType, stringType, type Type } from '../compiler/semantic/plugins/type-inference/_types.js';

const T = { kind: 'typeParam', name: 'T' } as Type<string>;
const holding = (type: Type<string>): Type<string> =>
    ({ kind: 'object', properties: new Map([['value', { type, optional: false, readonly: false }]]), callSignatures: [], indexSignature: undefined }) as Type<string>;

/** whether `check extends target ? 1 : 2` is still a conditional type once evaluated */
const open = (check: Type<string>, target: Type<string>): boolean =>
{
    const literal = (value: number): Type<string> => ({ kind: 'literal', parent: numberType, value });
    return substituteTypeParams({ kind: 'conditional', checkType: check, extendsType: target, trueType: literal(1), falseType: literal(2) } as Type<string>, new Map([['Other', stringType]])).kind === 'conditional';
};

describe('a conditional type over a type parameter', () =>
{
    it('is open while the type it checks is the parameter, alone or in a union', () =>
    {
        assert.equal(open(T, stringType), true);
        assert.equal(open({ kind: 'union', members: [stringType, T] } as Type<string>, stringType), true);
    });

    it('is open when the answer depends on what the parameter is', () =>
    {
        assert.equal(open(holding(T), holding(stringType)), true);
        assert.equal(open(stringType, T), true);
    });

    it('is decided when the answer is the same whatever the parameter is', () =>
    {
        assert.equal(open(holding(T), numberType), false);
        assert.equal(open(holding(T), { kind: 'object', properties: new Map(), callSignatures: [], indexSignature: undefined } as Type<string>), false);
    });
});
