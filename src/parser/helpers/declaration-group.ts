import type { Statement } from '../statements/index.js';

/**
 * The statements of `initializer`: `let a = 1, b = 2` and a destructuring declaration parse as a block marked
 * `variableDeclarationGroup`, whose declarations belong to the scope around it, not to the block.
 */
export function declarationsOf(initializer: Statement): Statement[]
{
    const group = initializer as unknown as { variableDeclarationGroup?: boolean; statements?: Statement[] };
    return group.variableDeclarationGroup ? group.statements! : [initializer];
}
