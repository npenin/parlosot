import { AsExpression } from '../../../parser/plugins/as-operator-plugin.js';
import { CallExpression, ConstantExpression, ParameterExpression } from '../../../parser/expressions/index.js';
import { ExpressionType } from '../../../parser/expressions/expression-type.js';
import type { ExpressionLite } from '../../../parser/expressions/expression.js';
import type { TypeInferenceContext } from '../../semantic/plugins/type-inference.js';
import { isJavaScriptModule } from '../../semantic/plugins/type-inference/_javascript.js';
import { anyType, type Type } from '../../semantic/plugins/type-inference/_types.js';
import { compilerCall, type InferNode } from './written-calls.js';

type Node = Record<string, any>;

/** the declaration of the element in `loop`, a loop `walkCollection` wrote (collection-loop.ts) */
export function elementOf(loop: Node): Node
{
    const statements = loop['statements'] as Node[];
    return (statements[statements.length - 1]!['body'] as Node)['statements'][0] as Node;
}

/** the type of that element: that of the method of the collection that gives it */
export function elementTypeOf(loop: Node, context: TypeInferenceContext<any>, infer: InferNode): Type<any> | undefined
{
    const loc = loop['loc'];
    const at = <T extends object>(node: T): T => Object.assign(node, { loc });
    const collection = (loop['statements'] as Node[])[0]!['initializer'];
    const method = at(new ConstantExpression((elementOf(loop)['initializer'] as Node)['method'].value));
    const probe = compilerCall(at(new CallExpression(collection as never, method as never, [at(new ParameterExpression('undefined'))] as never, false)));
    return context.getType(infer(Object.assign(probe, { sourceInferred: true }) as unknown as ExpressionLite));
}

/**
 * That element is an `any` in plain JavaScript when the collection does not say what it holds: `new Map(pairs)` has no type arguments there, so that its
 * entries would be a `[K, V]` that no operator takes.
 */
export function readUntypedElement(loop: Node, context: TypeInferenceContext<any>, infer: InferNode): void
{
    const element = elementOf(loop), read = element['initializer'] as ExpressionLite;
    if (!isJavaScriptModule(context) || read.type !== ExpressionType.CallExpression)
        return;
    const type = elementTypeOf(loop, context, infer);
    if (type && isUnknown(type))
        element['initializer'] = Object.assign(new AsExpression(read, anyType), { loc: loop['loc'] });
}

function isUnknown(type: Type<any>): boolean
{
    return type.kind === 'typeParam' || type.kind === 'tuple' && type.elements.some(element => isUnknown(element.type as Type<any>));
}
