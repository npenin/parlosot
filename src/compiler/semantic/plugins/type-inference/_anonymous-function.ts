import type { Type } from './_types.js';

/** the node of a function inference writes itself: the parameters `names`, all declared with `parameterType`, and a body that returns `result` */
export function anonymousFunction(names: string[], parameterType: Type<any> | undefined, result: unknown, loc: unknown): unknown
{
    return {
        type: 'function-declaration', name: `anonymous<${crypto.randomUUID()}>`, isAsync: false, returnType: undefined,
        parameters: names.map(name => ({ name, type: 'parameter-declaration', declaredType: parameterType, mutable: true, optional: false, exported: false, rest: false, initializer: undefined, loc })),
        body: { statementKind: 'block', loc, statements: [{ statementKind: 'return', loc, value: result }] },
        exported: false, generic: undefined, loc,
    };
}
