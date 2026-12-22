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

/**
 * The variables that the head of a `for (let i = ..; ..; ..)` hides. Its declarations are registered in the scope around the loop: `restore`
 * gives the names back to the variables they had before it (`let n = 5; for (let n = 0; ..) { } n` is 5). One of the `pending` names, declared
 * after the loop, is unknown again.
 */
export function hiddenByLoop<T>(initializer: Statement | undefined, variables: Map<PropertyKey, T>, pending?: Map<string, unknown>): { restore(): void }
{
    const hidden: { name: string; variable: T | undefined }[] = [];
    for (const declaration of initializer ? declarationsOf(initializer) : [])
    {
        const { statementKind, name } = declaration as { statementKind?: string; name?: unknown };
        if (statementKind !== 'variable-declaration' || typeof name !== 'string')
            continue;
        const variable = variables.get(name);
        if (variable !== undefined || pending?.has(name))
            hidden.push({ name, variable });
    }
    return {
        restore: () =>
        {
            for (const { name, variable } of hidden)
                if (variable !== undefined)
                    variables.set(name, variable);
                else
                    variables.delete(name);
        },
    };
}
