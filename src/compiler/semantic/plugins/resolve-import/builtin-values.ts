import { ExpressionType } from '../../../../parser/expressions/expression-type.js';
import type { Program } from '../../../../parser/statements/index.js';
import type { Located } from '../../../../shared/extensions.js';
import { builtinMemberOf, builtinValueNames, builtinValueOf, replacedMethods } from '../../../runtime-classes.js';
import { notePrototypeUse } from './_prototype-use.js';
import { builtInType } from '../type-inference/_types.js';

/**
 * Marks the places where a built-in (`registerBuiltinValue`) may be taken as a value: its name anywhere but as what a member is read from or a
 * function called by it (`builtinValue`), a member of it read without a call (`builtinMember`), and its `prototype`, when it has one
 * (`builtinPrototype`). Only the position is known here:
 * whether the name is the built-in (no declaration of the program hides it) and whether a value of it is wanted is up to inference and emit.
 * A prototype the program can reach is noted for the whole program, whose module table is `modules`.
 */
export function markBuiltinValues(program: Located & Program, modules: object | undefined): void
{
    // a name the module imports itself is what it imports
    const imported = new Set<string>();
    for (const statement of program.statements)
        for (const item of (statement as { statementKind?: string; imports?: { name: string; alias?: string }[] }).imports ?? [])
            imported.add(item.alias ?? item.name);

    const marked = (name: unknown): boolean => !!builtinValueOf(name) && !imported.has(name as string);
    const seen = new Set<object>();
    // a built-in taken as a value in a module that reads the `prototype` of something else may be read from there (`const O = Object; O.prototype`)
    const values: { aliasedPrototype?: boolean }[] = [];
    let readsPrototype = false;
    let namesPrototype = false;
    const copied = new Set<object>();
    /** `asValue`: whether the node stands where its value is used */
    const scan = (value: unknown, asValue: boolean): void =>
    {
        if (typeof value !== 'object' || value === null || seen.has(value))
            return;
        seen.add(value);
        if (Array.isArray(value))
        {
            const items: any = value;
            for (let i = 0; i < items.length; i++)
                scan(items[i], true);
            return;
        }
        if (value instanceof Map || value instanceof Set || value instanceof RegExp)
            return;
        const node = value as { type?: unknown; name?: unknown; source?: { type?: unknown; name?: unknown }; member?: { value?: unknown }; builtinValue?: string; builtinMember?: string; builtinPrototype?: string; builtinRead?: string };
        if (node.type === ExpressionType.ParameterExpression)
        {
            if (asValue && marked(node.name))
            {
                node.builtinValue = node.name as string;
                if (builtinValueOf(node.name)!.prototype)
                    values.push(node as { aliasedPrototype?: boolean });
            }
        }
        else if (node.type === ExpressionType.MemberExpression && asValue)
        {
            const member = node.member?.value;
            if (member === 'prototype' && node.source?.type === ExpressionType.ParameterExpression && marked(node.source.name) && builtinValueOf(node.source.name)!.prototype)
            {
                node.builtinPrototype = node.source.name as string;
                namesPrototype = true;
            }
            else if (member === 'prototype')
                readsPrototype = true;
            if (node.source?.type === ExpressionType.ParameterExpression && marked(node.source.name) && typeof member === 'string' && member !== 'prototype' && !builtinValueOf(node.source.name)!.staticMembers.has(member))
                node.builtinMember = node.source.name as string;
            const read = builtinMemberOf(member);
            if (read)
                node.builtinRead = read;
        }
        // `Object.getPrototypeOf(x)`: the prototype of a built-in, named by no one. (`Object.create(Object.getPrototypeOf(x))` makes an object of its own.)
        const functions = replacedMethods();
        const called = node as { method?: { value?: unknown }; arguments?: unknown };
        if (functions && node.type === ExpressionType.CallExpression && called.method?.value === functions.copiedBy && Array.isArray(called.arguments))
            for (const argument of called.arguments as { method?: { value?: unknown } }[])
                if (argument?.method?.value === functions.reachedBy)
                    copied.add(argument);
        if (functions && !copied.has(value) && (called.method?.value === functions.reachedBy || node.member?.value === functions.reachedBy))
            namesPrototype = true;
        // an operator that takes a type on its right (`x instanceof Object`): inference may replace the reference by the type, so the name is kept
        // (the parser gives some names as the global type itself, which has none)
        const type = (node as { right?: { kind?: string; name?: unknown } }).right;
        const typeName = type?.kind === 'typeRef' ? type.name : type?.kind ? builtinValueNames().find(name => builtInType(name, undefined) === type) : undefined;
        if (marked(typeName))
            (node as { builtinRight?: string }).builtinRight = typeName as string;
        for (const [key, child] of Object.entries(value))
            // (the entries of an object or array literal are written as members: what they hold is stored, a value)
            if (key === 'init' && Array.isArray(child))
                for (const entry of child as { source?: unknown; member?: unknown }[])
                {
                    scan(entry.member, true);
                    scan(entry.source, true);
                }
            else
            // what a member is read from and what is called are no values here. (The target of a write is marked like a value: the operator
            // that writes it does not emit it as one.)
            scan(child, !(key === 'source' && (node.type === ExpressionType.MemberExpression || node.type === ExpressionType.CallExpression) && (child as { type?: unknown } | undefined)?.type === ExpressionType.ParameterExpression)
                && !(key === 'method' && node.type === ExpressionType.CallExpression));
    };
    for (const statement of program.statements)
        if ((statement as { statementKind?: string }).statementKind !== 'import-declaration')
            scan(statement, true);
    if (readsPrototype)
        for (const node of values)
            node.aliasedPrototype = true;
    if (namesPrototype || readsPrototype && values.length > 0)
        notePrototypeUse(modules);
}
