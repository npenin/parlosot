import assert from 'node:assert';
import { describe, it } from 'node:test';
import { cloneWith } from '../compiler/semantic/plugins/type-inference/_monomorphize.js';

describe('cloning a generic template', () =>
{
    it('copies the maps of the types a template already holds, replacing the type parameters in them', () =>
    {
        const number = { kind: 'primitive', name: 'number' };
        const template = { kind: 'object', properties: new Map([['item', { type: { kind: 'typeParam', name: 'T' } }]]) };

        const copy = cloneWith(template, new Map([['T', number]])) as typeof template;

        assert.notStrictEqual(copy.properties, template.properties);
        assert.strictEqual(copy.properties.get('item')!.type, number);
        assert.strictEqual(template.properties.get('item')!.type.kind, 'typeParam');
    });
});
