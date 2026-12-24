/** What `=` does to the types of its operands: the hooks of its declaration. */
import { markHeldStructurally } from '../../semantic/plugins/type-inference/_structural.js';
import type { ExpressionLite } from '../../../parser/expressions/expression.js';
import type { BinaryExpression } from '../../../parser/expressions/binary-expression.js';
import type { TypeInferenceContext } from '../../semantic/plugins/type-inference.js';
import { adoptDeclaredTypeArguments } from '../../semantic/plugins/type-inference/_contextual.js';
import { contextualizeLambdas, contextualizeObjectLiteral } from '../../semantic/plugins/type-inference/_implicit-casts.js';

/** the parameters of an assigned lambda take their types from the target */
export function beforeAssignedValue(context: TypeInferenceContext<any>, expression: BinaryExpression<ExpressionLite>): void
{
    contextualizeLambdas(expression.right, context.getType(expression.left), context);
}

export function afterAssignedValue(context: TypeInferenceContext<any>, expression: BinaryExpression<ExpressionLite>): void
{
    const name = (expression.left as unknown as { name?: unknown }).name;
    // `if (x === undefined) x = load();`: what was known about `x` no longer holds
    if (typeof name === 'string')
    {
        const variable = context.lookupVariable(name);
        if (variable?.declaredType)
        {
            context.registerVariable({ name, type: variable.declaredType, declaredType: variable.declaredType, mutable: variable.mutable, exported: false });
            context.setType(expression.left, variable.declaredType);
        }
    }
    adoptDeclaredTypeArguments(context, expression.right, context.getType(expression.left));
    // `x = { list: [1, "a"] }` with an `any` x: the literal is built holding boxes, like in a declaration.
    // (the declared type of a variable: `let x: any = null` is narrowed to what was assigned last)
    const target = typeof name === 'string' ? context.lookupVariable(name)?.type : context.getType(expression.left);
    if (target?.kind === 'primitive' && (target.name === 'any' || target.name === 'unknown'))
        contextualizeObjectLiteral(expression.right, target, context);
    // a literal stored into a native array type (`later = [1, 2]` into a `u32[]`) is built as that type
    else if ((expression.right as { newType?: string }).newType === '[')
        contextualizeObjectLiteral(expression.right, context.getType(expression.left) ?? target, context);
    // `p = map`, where `p` is of an object type
    markHeldStructurally(expression.right, target, context);
}
