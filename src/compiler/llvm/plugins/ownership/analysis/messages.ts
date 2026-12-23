/** The parts that messages about moves and borrows share: points of the source, and names of owners. */
import type { SourcePosition } from '../../../../../parser/types.js';
import type { Node } from '../ast.js';

export function positionOf(node: Node | undefined): SourcePosition | undefined
{
    return node?.['loc']?.start;
}

export function onLine(at: SourcePosition | undefined): string
{
    return at?.line === undefined ? '' : ` at line ${at.line}`;
}

export function unmarked(owner: string): string
{
    return owner.replace(/^@/, '');
}

/** a point of the program, for the lines that follow the first one of a message */
export function note(at: SourcePosition | undefined, text: string, use?: SourcePosition): string
{
    if (at?.line === undefined)
        return '';
    // what does not come before the use in the source, but happened before it, is from an earlier turn of a loop
    const looped = use && at.offset >= use.offset ? ', in an earlier iteration of the loop' : '';
    return `\n  line ${at.line}:${at.column}: ${text}${looped}`;
}
