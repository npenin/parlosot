/**
 * Whether what runs before a declaration of a statement list can come to read the variable: a check for that is emitted nowhere else.
 * It goes by names: a statement that runs reaches what it names, and what the functions, classes and variables of those names name in turn.
 */
import { referencedNames } from '../plugins/statements/function-hoisting.js';

interface Declared
{
    statementKind?: string;
    type?: string;
    name?: unknown;
    initializer?: { type?: string };
    extends?: { name?: unknown };
    properties?: { static?: boolean; modifiers?: { static?: boolean }; initializer?: unknown }[];
}

/** a statement without what wraps the declaration in it (`export`, or the expression statement of a plain `function f() {}`) */
function declarationOf(statement: unknown): Declared
{
    const written = statement as { statementKind?: string; declaration?: unknown; expression?: { type?: string } };
    if (written.statementKind === 'export-declaration' && written.declaration)
        return written.declaration as Declared;
    return (written.statementKind === 'expression' && written.expression?.type === 'function-declaration' ? written.expression : statement) as Declared;
}

/** nothing runs where it is written: a function, a variable that holds one, a class whose static members have no initial value, a type */
function isInert(declared: Declared): boolean
{
    switch (declared.statementKind)
    {
        case 'variable-declaration':
            return declared.initializer?.type === 'function-declaration';
        case 'class-declaration':
            return !declared.properties?.some(property => !!property.initializer && (property.static || property.modifiers?.static));
        case 'import-declaration':
        case 'interface-declaration':
        case 'type-alias-declaration':
            return true;
        default:
            return declared.type === 'function-declaration';
    }
}

export class EarlyReach
{
    private readonly declared: Declared[];
    private readonly names: (Set<string> | undefined)[] = [];
    private byName: Map<string, number> | undefined;

    constructor(private readonly statements: readonly unknown[])
    {
        this.declared = statements.map(declarationOf);
    }

    /** whether a statement before the one at `index` may read `name`, which that one declares */
    mayRead(name: string, index: number): boolean
    {
        const seen = new Set<string>();
        for (let i = 0; i < index; i++)
            if (!isInert(this.declared[i]!) && this.reaches(i, name, seen))
                return true;
        return false;
    }

    private reaches(index: number, target: string, seen: Set<string>): boolean
    {
        const names = this.names[index] ??= this.namesIn(index);
        if (names.has(target))
            return true;
        for (const name of names)
        {
            const next = this.declarationNamed(name);
            if (next === undefined || seen.has(name))
                continue;
            seen.add(name);
            if (this.reaches(next, target, seen))
                return true;
        }
        return false;
    }

    private namesIn(index: number): Set<string>
    {
        const names = referencedNames(this.statements[index], new Set());
        const base = this.declared[index]!.extends?.name;
        if (typeof base === 'string')
            names.add(base);
        return names;
    }

    private declarationNamed(name: string): number | undefined
    {
        if (!this.byName)
        {
            this.byName = new Map();
            for (let i = 0; i < this.declared.length; i++)
            {
                const own = this.declared[i]!.name;
                if (typeof own === 'string')
                    this.byName.set(own, i);
            }
        }
        return this.byName.get(name);
    }
}
