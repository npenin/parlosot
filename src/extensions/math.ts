/**
 * Math Extension
 * 
 * Provides mathematical operators:
 * - Arithmetic: +, -, *, /, %
 * - Unary: +, -
 */

// import { AdditionOperatorPlugin } from '../compiler/plugins/operators/addition.js';
// import { SubtractionOperatorPlugin } from '../compiler/plugins/operators/subtraction.js';
// import { MultiplicationOperatorPlugin } from '../compiler/plugins/operators/multiplication.js';
// import { DivisionOperatorPlugin } from '../compiler/plugins/operators/division.js';
// import { ModuloOperatorPlugin } from '../compiler/plugins/operators/modulo.js';
// import { UnaryMinusOperatorPlugin } from '../compiler/plugins/operators/unary-minus.js';
// import { UnaryPlusOperatorPlugin } from '../compiler/plugins/operators/unary-plus.js';
import { numberOperators as operators } from '../compiler/plugins/ecmascript-base/number.operators.js';
import type { Extension } from '../core/extension-loader/extension-loader.js';
import { operatorPlugin, operatorPluginOf } from '../shared/operator-registry.js';

/**
 * Math extension - arithmetic and unary operators.
 */
export const MathExtension: Extension<any> = {
    metadata: {
        name: 'math',
        version: '1.0.0',
        description: 'Mathematical operators: +, -, *, /, %, unary +/-',
    },
    /**
     * Return all math extension plugins.
     */
    plugins: [
        // Binary arithmetic operators
        operatorPluginOf(operators),
        // new AdditionOperatorPlugin(),
        // new SubtractionOperatorPlugin(),
        // new MultiplicationOperatorPlugin(),
        // new DivisionOperatorPlugin(),
        // new ModuloOperatorPlugin(),
        // // Unary operators
        // new UnaryMinusOperatorPlugin(),
        // new UnaryPlusOperatorPlugin(),
    ]
};
