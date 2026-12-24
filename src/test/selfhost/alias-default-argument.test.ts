// A generic alias used without arguments, `type Emitted<T = Output> = Result<T>`: its members are read with the default of `T`,
// also by the quiet lookup narrowing uses, and in a module that does not know the name `Output`.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { registerAliasParameters } from '../../compiler/semantic/plugins/type-inference/_alias-arguments.js';
import { TypeInferenceMemberExpressionWalkerPlugin } from '../../compiler/semantic/plugins/type-inference/member.js';
import type { ObjectType, Type } from '../../compiler/semantic/plugins/type-inference/_types.js';

type Lookup = Parameters<typeof TypeInferenceMemberExpressionWalkerPlugin.findMemberQuietly>[2];

const output = { kind: 'object', name: 'Output', properties: new Map(), callSignatures: [] } as unknown as ObjectType<any>;
const parameter = { kind: 'typeParam', name: 'T' } as Type<any>;
const result = { kind: 'object', name: 'Result', properties: new Map([['output', { type: parameter }]]), callSignatures: [] } as unknown as ObjectType<any>;

function read(typeArgs: Type<any>[]): Type<any> | undefined
{
    // the reading module knows the alias, not the name its default is written with
    const context = { modules: new Map(), lookupVariable: (name: string) => name === 'EmittedForTest' ? { type: result } : undefined } as unknown as Lookup;
    const reference = { kind: 'typeRef', name: 'EmittedForTest', typeArgs } as unknown as Type<any>;
    return TypeInferenceMemberExpressionWalkerPlugin.findMemberQuietly(reference, 'output', context, 0);
}

describe('the default argument of a generic alias', () =>
{
    registerAliasParameters('EmittedForTest', [{ name: 'T', default: { kind: 'typeRef', name: 'Output', typeArgs: [] } }],
        type => type.kind === 'typeRef' && type.name === 'Output' ? output : type);

    it('is what a member of the alias is read with, as its own module understands it', () =>
    {
        assert.equal(read([]), output);
    });

    it('gives way to the argument written', () =>
    {
        const text = { kind: 'primitive', name: 'string' } as Type<any>;
        assert.equal(read([text]), text);
    });
});
