/** Finds which constructor parameters end up in the borrow fields of a class, and refuses a field set any other way. */
import { isBorrow, isIdentifier, thisField, type Node, type Report } from './ast.js';
import type { ClassInfo } from './class-info.js';

/**
 * Every borrow field must be set, from a parameter, by a statement of the constructor itself: that is what tells which
 * arguments a new instance borrows.
 */
export function checkBorrowFields(node: Node, classes: Map<string, ClassInfo>, report: Report): void
{
    const info = classes.get(node['name']);
    const borrowed = (node['properties'] as Node[]).filter(property => property['borrow']);
    if (!borrowed.length)
        return;
    if (!info || info.plain)
        return report(`A borrow field requires a native class: '${node['name']}' is not native`, node['loc']);

    const unset = new Set(info.borrowFields.keys());
    for (const statement of (info.constructorNode?.['body']?.statements ?? []) as Node[])
    {
        const expression = statement.expression;
        const field = thisField(expression?.left);
        if (field === undefined || !info.borrowFields.has(field))
            continue;
        const value = isBorrow(expression.right) ? expression.right.operand : expression.right;
        if (isIdentifier(value))
        {
            unset.delete(field);
            info.storedParameters.add(value.name);
        }
    }
    for (const field of unset)
        report(`The borrow field '${field}' of '${node['name']}' must be set from a borrow parameter by the constructor (this.${field} = <parameter>)`, node['loc']);
}
