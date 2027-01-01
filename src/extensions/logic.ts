/**
 * Logic Extension
 * 
 * Provides logical and comparison operators plus control flow statements:
 * - Comparison: ==, !=, ===, !==, <, >, <=, >=
 * - Logical: &&, ||, !, ??
 * - Control flow: if, while, for, switch, break, continue
 */

// Comparison operators
// import { EqualOperatorPlugin } from '../compiler/plugins/operators/equal.js';
// import { NotEqualOperatorPlugin } from '../compiler/plugins/operators/not-equal.js';
// import { StrictEqualParserPlugin } from '../compiler/plugins/operators/strict-equal.js';
// import { StrictNotEqualOperatorPlugin } from '../compiler/plugins/operators/strict-not-equal.js';
// import { LessThanOperatorPlugin } from '../compiler/plugins/operators/less-than.js';
// import { GreaterThanOperatorPlugin } from '../compiler/plugins/operators/greater-than.js';
// import { LessThanOrEqualOperatorPlugin } from '../compiler/plugins/operators/less-than-or-equal.js';
// import { GreaterThanOrEqualOperatorPlugin } from '../compiler/plugins/operators/greater-than-or-equal.js';

// Logical operators
// import { LogicalAndOperatorPlugin } from '../compiler/plugins/operators/logical-and.js';
// import { LogicalOrOperatorPlugin } from '../compiler/plugins/operators/logical-or.js';
// import { LogicalNotOperatorPlugin } from '../compiler/plugins/operators/logical-not.js';
// import { CoalescingOperatorPlugin } from '../compiler/plugins/operators/coalescing.js';

// Control flow statements
import { IfStatementPlugin } from '../compiler/plugins/statements/if-statement.js';
import { TryStatementPlugin } from '../compiler/plugins/statements/try-statement.js';
import { WhileStatementPlugin } from '../compiler/plugins/statements/while-statement.js';
import { ForStatementPlugin } from '../compiler/plugins/statements/for-statement.js';
import { SwitchStatementPlugin } from '../compiler/plugins/statements/switch-statement.js';
import { BreakStatementPlugin } from '../compiler/plugins/statements/break-statement.js';
import { ContinueStatementPlugin } from '../compiler/plugins/statements/continue-statement.js';
import type { Extension } from '../core/extension-loader/extension-loader.js';
import { DoWhileStatementPlugin } from '../compiler/plugins/statements/do-while-statement.js';

/**
 * Logic extension - comparison, logical operators, and control flow.
 */
export const LogicExtension: Extension<any> = {
    metadata: {
        name: 'logic',
        version: '1.0.0',
        description: 'Logical/comparison operators and control flow statements',
    },
    /**
     * Return all logic extension plugins.
     */
    plugins: [
        // Comparison operators
        // new EqualOperatorPlugin(),
        // new NotEqualOperatorPlugin(),
        // new StrictEqualParserPlugin(),
        // new StrictNotEqualOperatorPlugin(),
        // new LessThanOperatorPlugin(),
        // new GreaterThanOperatorPlugin(),
        // new LessThanOrEqualOperatorPlugin(),
        // new GreaterThanOrEqualOperatorPlugin(),
        // // Logical operators
        // new LogicalAndOperatorPlugin(),
        // new LogicalOrOperatorPlugin(),
        // new LogicalNotOperatorPlugin(),
        // new CoalescingOperatorPlugin(),
        // Control flow statements
        new IfStatementPlugin(),
        new WhileStatementPlugin(),
        new TryStatementPlugin(),
        new DoWhileStatementPlugin(),
        new ForStatementPlugin(),
        new SwitchStatementPlugin(),
        new BreakStatementPlugin(),
        new ContinueStatementPlugin(),

    ]
};
