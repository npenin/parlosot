import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { bindTypeParams } from '../compiler/semantic/plugins/type-inference/_bind-type-params.js';

const reference = (name: string) => ({ kind: 'typeRef', name, typeArgs: [] as unknown[] });
const parameter = (name: string) => ({ kind: 'typeParam', name });

describe('binding references to type parameters', () =>
{
    it('binds the parameters of a class, a method and an alias where they are declared, and nowhere else', () =>
    {
        const inClass = reference('T'), ofMethod = reference('U'), outside = reference('U'), inAlias = reference('A'), after = reference('T');
        bindTypeParams({ statements: [
            { statementKind: 'class-declaration', name: 'Box', types: [parameter('T')], properties: [{ type: inClass }, { type: outside }], methods: [{ generic: [parameter('U')], returnType: ofMethod }] },
            { statementKind: 'type-alias-declaration', source: { kind: 'generic', name: 'Alias', typeParams: [parameter('A')] }, type: { kind: 'union', members: [inAlias] } },
            { statementKind: 'variable-declaration', declaredType: after },
        ] });
        assert.deepEqual([inClass, ofMethod, outside, inAlias, after].map(type => type.kind), ['typeParam', 'typeParam', 'typeRef', 'typeParam', 'typeRef']);
    });

    it('leaves a local class that hides the parameter', () =>
    {
        const hidden = reference('T'), returned = reference('T');
        bindTypeParams({ statements: [{ type: 'function-declaration', name: 'f', generic: [parameter('T')], returnType: returned,
            body: { statements: [{ statementKind: 'class-declaration', name: 'T' }, { declaredType: hidden }] } }] });
        assert.deepEqual([hidden.kind, returned.kind], ['typeRef', 'typeParam']);
    });

    it('does not reach into the built-in declarations a module refers to', () =>
    {
        const own = reference('T'), shared = reference('T');
        bindTypeParams({ statements: [{ statementKind: 'class-declaration', name: 'Box', types: [parameter('T')],
            properties: [{ type: { kind: 'typeRef', base: { kind: 'generic', name: 'Partial', base: shared }, typeArgs: [own] } }], overloads: [{ type: shared }] }] });
        assert.deepEqual([own.kind, shared.kind], ['typeParam', 'typeRef']);
    });
});
