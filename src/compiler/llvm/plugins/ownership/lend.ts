/**
 * `Lend<T>` (`ecmascript-base/lend.tsn`) as the ownership checks see it. The class is trusted code, known here by name;
 * its generic calls have been rewritten by then: `Lend.run(f)` is `Lend$$run$T(f)`, `h.with(f)` is
 * `Lend$T$$with$R(h, f)`, and a `Lend<T>` is an instance of the class `Lend$T`.
 */
import { runtimeFile } from '../../../../shared/source-root.js';
import { isIdentifier, memberName, receiverOf, type Node } from './ast.js';

const maker = /^Lend\$\$(run|of)\$(.+)$/;
const user = /^Lend\$(.+?)\$\$(with|withMut)\$(.+)$/;

/** the classes of the module being checked that are the built-in `Lend`, not one of its own by that name */
let builtin = new Set<string>();

/** to call before checking a module, with its class declarations */
export function findLendClasses(classNodes: Node[]): void
{
    builtin = new Set(classNodes
        .filter(node => node['monomorphicOrigin']?.template.module.path === runtimeFile('lend.tsn'))
        .map(node => node['name'] as string));
}

/** a built-in `Lend<T>` class */
export function isLend(name: unknown): name is string
{
    return typeof name === 'string' && builtin.has(name);
}

/** the trusted code itself: its classes and the functions made from their methods */
export function isLendCode(name: unknown): boolean
{
    return builtin.size > 0 && String(name).startsWith('Lend$');
}

/** the `T` of the class `Lend$T` */
export function lentType(className: string): string
{
    return className.slice('Lend$'.length);
}

export type LendCall = {
    op: 'run' | 'of' | 'with' | 'withMut' | 'take',
    /** the class of the result */
    result: string,
    /** the `T` of the handle the call is made on */
    on?: string,
    /** the handle the call is made on */
    handle?: Node,
    /** the function given to run on the value */
    callback?: Node,
};

/** what `node` asks of a `Lend`, if anything; `classOf` names the class of a receiver */
export function lendCall(node: Node | undefined, classOf: (receiver: Node) => string | undefined): LendCall | undefined
{
    if (node?.['type'] !== 'call')
        return undefined;
    const method = node['method'];
    const receiver = receiverOf(node);
    if (!receiver)
    {
        if (!isIdentifier(method))
            return undefined;
        const made = maker.exec(method['name']);
        if (made && isLend(`Lend$${made[2]}`))
            return { op: made[1] as 'run' | 'of', result: `Lend$${made[2]}`, ...(made[1] === 'run' ? { callback: node['arguments'][0] } : {}) };
        const used = user.exec(method['name']);
        return used && isLend(`Lend$${used[1]}`) ? { op: used[2] as 'with' | 'withMut', on: used[1]!, result: `Lend$${used[3]}`, handle: node['arguments'][0], callback: node['arguments'][1] } : undefined;
    }
    if (memberName(node['source'] ? method : method['member']) !== 'take')
        return undefined;
    const className = classOf(receiver);
    return isLend(className) ? { op: 'take', on: lentType(className), result: lentType(className), handle: receiver } : undefined;
}
