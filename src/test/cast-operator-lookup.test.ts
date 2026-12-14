/**
 * The cast operator lookup remembers which operators take a simple source type: the answers stay per operator and per type.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/cast-operator-lookup.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { findCastOperator, setLookupCastOperators } from '../compiler/semantic/plugins/type-inference/_type-match.js';

const primitive = (name: string) => ({ kind: 'primitive', name }) as never;
const native = (kind: string) => ({ kind: 'native', native: { kind } }) as never;
const cast = (from: unknown, to: unknown) => ({ operator: '<>', parameters: [{ name: 'this', type: from }], returnType: to }) as never;

describe('cast operator lookup', () =>
{
    it('gives the same answer again, and tells sources, targets and operators apart', () =>
    {
        const fromString = cast(primitive('string'), native('ptr'));
        const fromByte = cast(native('u8'), primitive('string'));
        let operators: never[] = [fromString, fromByte];
        setLookupCastOperators(() => operators);
        try
        {
            for (let round = 0; round < 2; round++)
            {
                assert.equal(findCastOperator(primitive('string'), native('ptr')), fromString);
                assert.equal(findCastOperator(native('u8'), primitive('string')), fromByte);
                assert.equal(findCastOperator(primitive('boolean'), native('ptr')), undefined);
                assert.equal(findCastOperator(primitive('string'), primitive('boolean')), undefined);
            }
            // an operator registered later is asked too
            const fromBoolean = cast(primitive('boolean'), native('ptr'));
            operators = [fromString, fromByte, fromBoolean];
            assert.equal(findCastOperator(primitive('boolean'), native('ptr')), fromBoolean);
        }
        finally
        {
            setLookupCastOperators(undefined);
        }
    });
});
