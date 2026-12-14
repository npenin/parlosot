/**
 * The wall between `owned` code and the rest (D6), within one module.
 *
 * Only `owned` code may use `owned` code: other code can neither name an owned function, create an instance of an owned
 * class, nor call an owned method. `owned function main` is the way in, as the runtime calls it.
 *
 * The other direction (what owned code may hand to other code) is checked with the moves, in `analysis.ts`.
 *
 * Without types to go by here, the class of a receiver is taken from its declared type or from `new`.
 */
import { childrenOf, isIdentifier, memberName, typeName, type Node, type Report } from './ast.js';
import { isOwnedMap, mapInternals, mapValue } from './owned-map.js';
import { isLend, isLendCode, lendCall } from './lend.js';

type ClassBoundary = { owned: boolean, holds: string | undefined, copy: boolean, methods: Map<string, { static: boolean }> };

/** the owned functions and classes a module imports: other code may not use them either */
export type ImportedBoundary = {
    functions: Set<string>,
    classes: Map<string, { owned: boolean, methods: Map<string, { static: boolean }> }>,
};

export function checkBoundary(program: Node, report: Report, imported: ImportedBoundary): void
{
    /** by name; an imported one has no node here */
    const functions = new Map<string, Node | undefined>([...imported.functions].map(name => [name, undefined]));
    const classes = new Map<string, ClassBoundary>([...imported.classes].map(([name, boundary]) => [name, { owned: boundary.owned, holds: undefined, copy: !boundary.owned, methods: boundary.methods }]));

    const seen = new Set<Node>();
    const collect = (node: Node) =>
    {
        if (seen.has(node))
            return;
        seen.add(node);
        if (node['statementKind'] === 'class-declaration')
        {
            const owned = !!node['modifiers']?.isOwned || isOwnedMap(node['name']);
            classes.set(node['name'], {
                owned,
                holds: isOwnedMap(node['name']) ? mapValue(node) ?? '' : undefined,
                copy: !!node['modifiers']?.isCopy,
                methods: new Map((node['methods'] as Node[]).filter(method => owned || method['isOwned']).map(method => [method['name'], { static: !!method['static'] }])),
            });
        }
        // methods carry a visibility; only functions are used by name
        else if (node['type'] === 'function-declaration' && node['isOwned'] && !('visibility' in node))
            functions.set(node['name'], node);
        childrenOf(node).forEach(collect);
    };
    collect(program);

    /** what a name stands for where it is used: the class of a variable when known, `undefined` otherwise */
    type Scope = Map<string, string | undefined>;

    const classCreated = (node: Node | undefined): string | undefined =>
    {
        if (node?.['type'] !== 'instantiate')
            return undefined;
        const method = node['callExpression']?.method;
        return method?.name ?? method?.value;
    };

    /** the class of an expression, as far as it can be told without types */
    const classOf = (node: Node | undefined, scope: Scope): string | undefined =>
    {
        if (!node)
            return undefined;
        if (isIdentifier(node))
            return scope.get(node['name']);
        return classCreated(node) ?? lendCall(node, receiver => classOf(receiver, scope))?.result;
    };

    /** the callbacks given to a `Lend`: the one way other code names an owned function */
    const lent = new Set<Node>();
    /** a class that only owned code may reach into, whose values nothing can copy */
    const closed = (name: string) => classes.has(name) && !classes.get(name)!.copy;

    const checkMap = (node: Node, scope: Scope) =>
    {
        const created = classCreated(node);
        const holds = created === undefined ? undefined : classes.get(created)?.holds;
        if (holds !== undefined && (!classes.get(holds)?.owned || classes.get(holds)!.copy))
            report(`An OwnedMap holds instances of an owned class that is not a copy one: '${holds}' is not one`, node['loc']);
        const method = node['type'] === 'call' ? node['method'] : node;
        const receiver: Node | undefined = node['source'] ?? (method?.type === 'member' ? method['source'] : undefined);
        const member = node['type'] === 'call' ? node['source'] ? method : method?.['member'] : node['member'];
        if (receiver && member && mapInternals.has(memberName(member)) && isOwnedMap(classOf(receiver, scope)))
            report(`'${memberName(member)}' is internal to OwnedMap`, node['loc']);
    };

    const checkLend = (node: Node, owned: boolean, scope: Scope) =>
    {
        if (isLend(classCreated(node)))
            return report('A Lend is made by Lend.run or Lend.of', node['loc']);
        if (node['type'] === 'member' && ['value', 'full', 'check'].includes(memberName(node['member'])) && isLend(classOf(node['source'], scope)))
            return report('A Lend is opaque: reach its value through with() or take()', node['loc']);

        const call = lendCall(node, receiver => classOf(receiver, scope));
        if (!call)
            return;
        const held = call.op === 'take' ? call.on! : call.result.slice('Lend$'.length);
        if (closed(held) && !classes.get(held)!.owned)
            report(`A Lend holds an owned class or a copy one: '${held}' is neither`, node['loc']);
        if (call.op === 'take' && !owned && closed(held))
            report(`'take()' moves the value out of a Lend: only owned code can`, node['loc']);
        if (!call.callback)
            return;

        const name = isIdentifier(call.callback) && !scope.has(call.callback['name']) ? call.callback['name'] : undefined;
        const callback = name === undefined ? undefined : functions.get(name);
        if (!callback)
            return report(`'Lend.${call.op}' takes an owned function of this module, by name`, node['loc']);
        lent.add(call.callback);
        if (callback['returnBorrow'])
            report(`'${name}' returns a borrow, which a Lend cannot hold`, node['loc']);
        if (call.on !== undefined && closed(call.on))
        {
            const borrow = callback['parameters'][0]?.borrow;
            if (!borrow || call.op === 'with' && borrow === 'exclusive')
                report(`'Lend.${call.op}' only lends the value: the parameter of '${name}' must be 'borrow${call.op === 'with' ? ' readonly' : ''} ${call.on}'`, node['loc']);
        }
    };

    const check = (node: Node, scope: Scope) =>
    {
        if (isIdentifier(node))
        {
            if (functions.has(node['name']) && !scope.has(node['name']) && !lent.has(node))
                report(`'${node['name']}' is owned: only owned code can use it`, node['loc']);
            return;
        }
        const created = classCreated(node);
        if (created !== undefined && classes.get(created)?.owned)
            return report(`'${created}' is an owned class: only owned code can create one`, node['loc']);
        if (node['type'] !== 'call')
            return;

        const method = node['method'];
        const receiver: Node | undefined = node['source'] ?? (method?.type === 'member' ? method['source'] : undefined);
        if (!receiver)
            return;
        const name = memberName(node['source'] ? method : method['member']);
        const variable = isIdentifier(receiver) && scope.has(receiver['name']);
        // `C.m()` names the class itself
        const className = classCreated(receiver) ?? (variable || receiver['name'] === 'this' ? scope.get(receiver['name']) : receiver['name']);
        const target = className === undefined ? undefined : classes.get(className)?.methods.get(name);
        if (target)
            report(`'${className}.${name}' is owned: only owned code can call it`, node['loc']);
    };

    const visited = new Set<Node>();
    const walk = (node: Node, owned: boolean, scope: Scope) =>
    {
        if (visited.has(node))
            return;
        visited.add(node);
        // the trusted class and the functions made from its methods
        if ((node['statementKind'] === 'class-declaration' || node['type'] === 'function-declaration') && (isLendCode(node['name']) || isOwnedMap(node['name'])))
            return;

        if (node['statementKind'] === 'class-declaration')
        {
            const inner: Scope = new Map(scope).set('this', node['name']);
            for (const child of childrenOf(node))
                walk(child, owned || !!node['modifiers']?.isOwned, inner);
            return;
        }
        if (node['parameters'] && node['body'])
        {
            const inner: Scope = new Map(scope);
            for (const parameter of node['parameters'] as Node[])
                inner.set(parameter['name'], typeName(parameter['declaredType']));
            for (const child of childrenOf(node))
                walk(child, owned || !!node['isOwned'], inner);
            return;
        }

        checkLend(node, owned, scope);
        checkMap(node, scope);
        if (!owned)
            check(node, scope);
        for (const child of childrenOf(node))
            walk(child, owned, scope);
        // after the initializer, which still sees the outer meaning of the name
        if (node['statementKind'] === 'variable-declaration' && typeof node['name'] === 'string')
            {
            const declared = typeName(node['declaredType']);
            scope.set(node['name'], declared && declared !== 'Lend' ? declared : classOf(node['initializer'], scope));
        }
    };

    walk(program, false, new Map());
}
