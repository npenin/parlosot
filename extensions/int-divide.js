/**
 * Example of an external operator: `a ~/ b`, a division that drops the remainder.
 *
 * An operator is one object: how it parses, what it accepts, what it returns, and what it compiles to.
 * After `pnpm build`, from the repository root:
 *
 *     node dist/cli.js extensions/int-divide.tsn -e ./extensions/int-divide.js -r
 */

import { operatorPlugin } from '../dist/shared/operator-registry.js';
import { numberType } from '../dist/compiler/semantic/plugins/type-inference/_types.js';
import { emitDivide } from '../dist/compiler/plugins/operator-emit/scalar.js';

const intDivide = {
    kind: 'function', operator: '~/', type: 'infix', tokenType: 'operator',
    // as `/`: every declaration of one symbol must agree on these two
    precedence: 70, associativity: 'left', parsingModes: ['expressions'],
    parameters: [{ name: 'left', type: numberType }, { name: 'right', type: numberType }],
    returnType: numberType,
    // what it compiles to (LLVM only): a division, then double -> i64 -> double
    emit(context, operands, expression)
    {
        const quotient = emitDivide(context, operands, expression);
        if (!quotient.success)
            return quotient;
        const i64 = { kind: 'i64' }, double = { kind: 'double' };
        const whole = context.nextSSA();
        const result = context.nextSSA();
        context.currentBlock.instructions.push(
            { kind: 'cast', op: 'fptosi', result: whole, value: quotient.output, toType: i64 },
            { kind: 'cast', op: 'sitofp', result, value: { kind: 'ssa', name: whole, type: i64 }, toType: double });
        return context.pass({ kind: 'ssa', name: result, type: double });
    },
};

export default {
    metadata: { name: 'int-divide', version: '1.0.0' },
    plugins: [operatorPlugin(intDivide)],
};
