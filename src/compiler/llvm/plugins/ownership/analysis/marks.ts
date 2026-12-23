/** Collects what a function does with its objects, then marks the AST with what the backend must release, copy and clone. */
import type { Node } from '../ast.js';
import { isLend } from '../lend.js';
import type { Locals } from './locals.js';

export class Marks
{
    private readonly uses: { node: Node, name: string, use: 'move' | 'copy' | 'drop' }[] = [];
    private readonly assignments: { node: Node, name: string }[] = [];
    private readonly fieldAssignments: { node: Node, className: string }[] = [];
    private readonly clones: { node: Node, className: string, how: 'glue' | 'method' | 'shallow' }[] = [];

    /** the value of the local `name` is taken at `node` */
    taken(node: Node, name: string, use: 'move' | 'copy' | 'drop'): void
    {
        this.uses.push({ node, name, use });
    }

    /** `node` gives the local `name` another value */
    assigned(node: Node, name: string): void
    {
        this.assignments.push({ node, name });
    }

    /** `node` replaces the object of an owned field */
    fieldAssigned(node: Node, className: string): void
    {
        this.fieldAssignments.push({ node, className });
    }

    cloned(node: Node, className: string, how: 'glue' | 'method' | 'shallow'): void
    {
        this.clones.push({ node, className, how });
    }

    /** the locals this function may release */
    private releasable(locals: Locals): Set<string>
    {
        // a destructible one is always released: everything that would have made that unsafe is an error
        const result = new Set([...locals.all()].filter(([, local]) => local.declaration && !local.ref && !isLend(local.className) && (local.info.sole || !local.escapes && !local.unknownOrigin)).map(([name]) => name));
        // moved from a local that may be shared: shared as well. A copy is a new instance whatever it was copied from.
        let changed = true;
        while (changed)
        {
            changed = false;
            for (const name of result)
            {
                const local = locals.get(name)!;
                if (local.info.sole)
                    continue;
                for (const origin of local.origins)
                    if (!locals.get(origin)!.info.copy && !result.has(origin))
                        changed = result.delete(name) || changed;
            }
        }
        return result;
    }

    write(locals: Locals): void
    {
        const releasable = this.releasable(locals);
        const glue = (name: string) =>
        {
            const { info, className } = locals.get(name)!;
            return info.sole || info.plain ? className : undefined;
        };
        for (const name of releasable)
            {
                // (stored apart: a string and `true` share no slot in the self-compiled compiler)
                const declaration: any = locals.get(name)!.declaration;
                const dropper = glue(name);
                if (dropper)
                    declaration['ownershipDrop'] = dropper;
                else
                    declaration['ownershipDrop'] = true;
            }
        for (const { node, name, use } of this.uses)
            // a copy is part of the meaning; the others only matter for a local that gets released
            if (use === 'copy' || releasable.has(name))
            {
                node['ownershipUse'] = use;
                if (glue(name))
                    node['ownershipGlue'] = glue(name);
            }
        for (const { node, name } of this.assignments)
            if (releasable.has(name))
            {
                node['ownershipRelease'] = name;
                if (glue(name))
                    node['ownershipGlue'] = glue(name);
            }
        for (const { node, className, how } of this.clones)
            node['ownershipClone'] = { className, how };
        for (const { node, className } of this.fieldAssignments)
            node['ownershipReleaseField'] = className;
    }
}
