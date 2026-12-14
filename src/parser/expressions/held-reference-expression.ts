import type { Located } from '../../shared/extensions.js';
import { ExpressionType } from './expression-type.js';
import type { ExpressionLite } from './expression.js';

/**
 * `body` reads and writes the place `target` names (`o().p`, `a[i()]`), whose object and key are evaluated once: what
 * `+=`, `??=` and `++` are rewritten into. `target` is the very node `body` reads and writes, not a copy of it.
 */
export interface HeldReferenceExpression
{
    type: ExpressionType.HeldReference;
    target: ExpressionLite;
    body: ExpressionLite;
}

export function heldReference(target: ExpressionLite, body: ExpressionLite): Located & ExpressionLite
{
    return { type: ExpressionType.HeldReference, target, body, loc: (body as Partial<Located>).loc ?? (target as Partial<Located>).loc } as unknown as Located & ExpressionLite;
}

export function isHeldReference(node: unknown): node is Located & HeldReferenceExpression
{
    return (node as { type?: unknown } | undefined)?.type === ExpressionType.HeldReference;
}
