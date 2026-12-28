import { nextInModule } from '../../pipeline/module-counters.js';
import type { Located } from '../../shared/extensions.js';
import type { VariableDeclaration } from '../statements/index.js';
import { NewExpression } from '../expressions/new-expression.js';
import { MemberExpression } from '../expressions/member-expression.js';
import { ParameterExpression } from '../expressions/parameter-expression.js';
import { ConstantExpression } from '../expressions/constant-expression.js';
import { CallExpression } from '../expressions/call-expression.js';
import { SpreadExpression } from '../expressions/spread-expression.js';
import { UnaryExpression } from '../expressions/unary-expression.js';
import { TernaryExpression } from '../expressions/ternary-expression.js';
import { TernaryOperator } from '../expressions/ternary-operator.js';


/** what the parser attaches to a written `delete o.k` (the emitter recognizes the operator by its name) */
const deleteOverloads = [{
    kind: 'function', operator: 'delete', type: 'prefix', precedence: 90, associativity: 'right', tokenType: 'keyword', parsingModes: ['statements'],
    parameters: [{ name: 'operand', type: { kind: 'primitive', name: 'any' }, optional: false, rest: false }],
    returnType: { kind: 'primitive', name: 'boolean' },
    emit: () => ({ error: "'delete' is only supported on a property of a plain object" }),
}];

/**
 * With `assign`, the pattern is the target of an assignment (`[a, o.b] = expr;`): its names and members are assigned instead of declared.
 *
 * `const { a, b: c } = expr;` and `const [x, y, ...rest] = expr;` become plain declarations:
 *
 *     const $d0 = expr; const a = $d0.a; const c = $d0.b; ...      const x = $d0[0]; const rest = $d0.slice(2);
 *
 * The temporary of an array pattern says how many elements are taken from it (`takenElements`, -1 for all).
 *
 * Nested patterns recurse. Declarations that are not patterns come back unchanged.
 */
export function expandDestructuring<T>(declaration: Located & VariableDeclaration<T>, assign = false): (Located & VariableDeclaration<T>)[]
{
    if (typeof declaration.name === 'string' || !declaration.initializer)
        return [declaration];
    const pattern = declaration.name as unknown as NewExpression<T>;
    const loc = declaration.loc;
    const temporary = `$d${nextInModule("destructuring")}`;
    const result: (Located & VariableDeclaration<T>)[] = [{ ...declaration, name: temporary, mutable: false }];

    const markTaken = (node: NewExpression<T>, held: object): void =>
    {
        if (node.newType === '[')
            Object.assign(held, { takenElements: node.init.some(entry => (entry.source as unknown as { type?: string }).type === 'spread') ? -1 : node.init.length });
    };
    markTaken(pattern, result[0]!);

    // `declare` and `expandPattern` call each other: the dialect has no forward reference to a later local, so go through a holder
    let expandRef: ((node: NewExpression<T>, object: string) => void) | undefined = undefined;
    const declare = (binding: unknown, value: unknown, fallback?: unknown): void =>
    {
        let target = binding as { type?: string; name?: unknown; newType?: string; operator?: string; left?: unknown; right?: unknown };
        // `{ a: b = 3 }` / `[a = 1]`: the default is written as an assignment
        if (target.type === 'binary' && target.operator === '=' || target.type === 'assignment')
        {
            fallback = target.right;
            target = target.left as typeof target;
        }
        if (fallback !== undefined)
        {
            // read once, then `read === undefined ? fallback : read`
            const read = `$d${nextInModule("destructuring")}`;
            result.push({ statementKind: 'variable-declaration', name: read, mutable: false, optional: false, exported: false, declaredType: undefined, initializer: value, loc } as unknown as Located & VariableDeclaration<T>);
            const reference = (name: string) => Object.assign(new ParameterExpression(name), { loc });
            const absent = { type: 'binary', operator: '===', left: reference(read), right: reference('undefined'), loc };
            // (this branch only runs when `read` is not undefined, and is typed so, like `read!`)
            const present = Object.assign(reference(read), { assertedPresent: true });
            value = Object.assign(new TernaryExpression(absent as never, TernaryOperator.Question, fallback as never, present as never), { loc });
        }
        // `[a, o.b] = value` (assign): each target is assigned, a name or a member
        if (assign && (target.type === 'param' && typeof target.name === 'string' || target.type === 'member'))
        {
            // (a shorthand `{ p }` holds its name as a plain object: the assignment needs the expression itself)
            const left = target.type === 'param' ? Object.assign(new ParameterExpression(target.name as string), { loc: (target as { loc?: unknown }).loc ?? loc }) : target;
            result.push({ statementKind: 'expression', expression: { type: 'binary', operator: '=', left, right: value, loc }, loc } as unknown as Located & VariableDeclaration<T>);
        }
        else if (target.type === 'param' && typeof target.name === 'string')
            result.push({ statementKind: 'variable-declaration', name: target.name, mutable: declaration.mutable, optional: false, exported: declaration.exported, ...(declaration.isVar ? { isVar: true } : {}), declaredType: undefined, initializer: value, loc } as unknown as Located & VariableDeclaration<T>);
        else if (target.type === 'new' && (target.newType === '{' || target.newType === '['))
        {
            // nested pattern: bind the value to a temporary first
            const inner = `$d${nextInModule("destructuring")}`;
            result.push({ statementKind: 'variable-declaration', name: inner, mutable: true, optional: false, exported: false, declaredType: undefined, initializer: value, loc } as unknown as Located & VariableDeclaration<T>);
            markTaken(target as unknown as NewExpression<T>, result[result.length - 1]!);
            expandRef!(target as unknown as NewExpression<T>, inner);
        }
    };

    const memberOf = (object: string, key: string | number): MemberExpression<any, any, any> =>
        Object.assign(new MemberExpression(Object.assign(new ParameterExpression(object), { loc }) as never, Object.assign(new ConstantExpression(key), { loc }) as never, false), { loc }) as never;

    const expandPattern = (node: NewExpression<T>, object: string): void =>
    {
        const taken: string[] = [];
        node.init.forEach((entry, index) =>
        {
            const source = entry.source as unknown as { type?: string; name?: unknown; source?: unknown; argument?: unknown; expression?: unknown };
            if (node.newType === '{' && source.type === 'spread')
            {
                // `{ a, ...rest }`: a copy of the object, from which the names taken before it are deleted
                const name = (source.source as { name: string }).name;
                const copy = new NewExpression(new MemberExpression(
                    new SpreadExpression(Object.assign(new ParameterExpression(object), { loc }) as never) as never,
                    Object.assign(new ConstantExpression('...'), { loc }) as never, false) as never);
                result.push(assign
                    ? { statementKind: 'expression', expression: { type: 'binary', operator: '=', left: source.source, right: Object.assign(copy, { newType: '{', loc }), loc }, loc } as unknown as Located & VariableDeclaration<T>
                    : { statementKind: 'variable-declaration', name, mutable: declaration.mutable, optional: false, exported: declaration.exported, ...(declaration.isVar ? { isVar: true } : {}), declaredType: undefined, initializer: Object.assign(copy, { newType: '{', loc }), loc } as unknown as Located & VariableDeclaration<T>);
                for (const key of taken)
                {
                    const removal = Object.assign(new UnaryExpression(memberOf(name, key) as never, 'delete' as never), { loc, overloads: deleteOverloads });
                    result.push({ statementKind: 'expression', expression: removal, loc } as unknown as Located & VariableDeclaration<T>);
                }
            }
            else if (node.newType === '{')
            {
                const member = entry.member as unknown as { name?: unknown; value?: unknown };
                const key = typeof member.name === 'string' ? member.name : String(member.value);
                taken.push(key);
                declare(entry.source, memberOf(object, key), (entry as { patternDefault?: unknown }).patternDefault);
            }
            else
            {
                // `...rest` (a spread of a name) takes the remaining elements
                if (source.type === 'spread')
                {
                    const rest = (source.source ?? source.argument ?? source.expression) as unknown;
                    const slice = Object.assign(new CallExpression(memberOf(object, 'slice').source as never, Object.assign(new ConstantExpression('slice'), { loc }) as never, [Object.assign(new ConstantExpression(index), { loc })] as never, false), { loc, compilerCall: true });
                    declare(rest, slice);
                }
                else
                    declare(entry.source, memberOf(object, index));
            }
        });
    };
    expandRef = expandPattern;
    expandPattern(pattern, temporary);
    return result;
}
