/**
 * Core Statements Extension
 * 
 * Provides core statement types:
 * - Variable declarations (let, const, var)
 * - Function declarations
 * - Return statement
 * - Assignment operator (=)
 * - Expression statements (catch-all)
 * - Brace block statements
 */

// Assignment operator
// import { AssignmentOperatorPlugin } from '../compiler/plugins/operators/assignment.js';

// Statement plugins
import { VariableDeclarationPlugin } from '../compiler/plugins/statements/variable-declaration.js';
import { FunctionDeclarationPlugin } from '../compiler/plugins/statements/function-declaration.js';
import { YieldStatementPlugin } from '../compiler/plugins/statements/yield-statement.js';
import { LabelledStatementPlugin } from '../compiler/plugins/statements/labelled-statement.js';
import { ReturnStatementPlugin } from '../compiler/plugins/statements/return-statement.js';
import { ExpressionStatementPlugin } from '../compiler/plugins/statements/expression-statement.js';
import { BraceBlockStatementPlugin } from '../compiler/plugins/statements/block-statement.js';
import type { Extension } from '../core/extension-loader/extension-loader.js';
import { AssignmentWalkerPlugin } from '../compiler/semantic/plugins/index.js';
import type { NoPhaseSupport } from '../pipeline/types.js';
import type { Located, LocatedASTNode } from '../shared/extensions.js';
import type { ExpressionLite } from '../parser/expressions/expression.js';
import { operatorPlugin } from '../shared/operator-registry.js';
import type { AssignmentExpression } from '../parser/expressions/assignment-expression.js';
import { ExpressionType } from '../parser/expressions/expression-type.js';
import { ModuleScheduler } from '../compiler/module-scheduler.js';
import { hoistVarDeclarations } from '../compiler/plugins/statements/var-hoisting.js';
import { hoistNestedFunctions } from '../compiler/plugins/statements/function-hoisting.js';
import { markRecursiveBindings } from '../compiler/plugins/statements/recursive-bindings.js';

/**
 * Core statements extension - fundamental statement types.
 */
export const CoreStatementsExtension: Extension<any> = {
    metadata: {
        name: 'core-statements',
        version: '1.0.0',
        description: 'Core statements: variables, functions, return, assignment, blocks',
    },
    /**
     * Return all core statement plugins.
     */
    plugins: [
        // Assignment operator

        // new AssignmentOperatorPlugin(),
        // Core statements
        new VariableDeclarationPlugin(),
        new FunctionDeclarationPlugin(),
        new ReturnStatementPlugin(),
        new BraceBlockStatementPlugin(),
        new LabelledStatementPlugin(),
        new YieldStatementPlugin(),
        // ExpressionStatement should be last (catch-all)
        new ExpressionStatementPlugin(),

        new AssignmentWalkerPlugin(),

    ]
};

// `var` is function-scoped and hoisted: see var-hoisting.ts
ModuleScheduler.registerParsedHook((modulePath, program) => hoistVarDeclarations(program));
// (after the `var`s: a hoisted function captures them)
ModuleScheduler.registerParsedHook((modulePath, program) => hoistNestedFunctions(program, /\.[cm]?js$/.test(modulePath)));
ModuleScheduler.registerParsedHook((modulePath, program) =>
{
    if (/\.[cm]?js$/.test(modulePath))
        markRecursiveBindings(program);
});
