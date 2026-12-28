import { ConstantExpression, ParameterExpression, TernaryExpression, TernaryOperator } from '../../../parser/expressions/index.js';
import { ExpressionType } from '../../../parser/expressions/expression-type.js';
import { AsExpression } from '../../../parser/plugins/as-operator-plugin.js';
import type { ExpressionLite } from '../../../parser/expressions/expression.js';
import type { TypeInferenceContext } from '../../semantic/plugins/type-inference.js';
import { isJavaScriptModule } from '../../semantic/plugins/type-inference/_javascript.js';
import { anyType } from '../../semantic/plugins/type-inference/_types.js';
import { iterationCall } from './any-iteration-type.js';
import { replacedIterationCall } from './replaced-iteration-type.js';
import { seesReplacedIterators, seesReplacedMethods, type InferNode } from './written-calls.js';
import { elementOf, elementTypeOf } from './untyped-collection-loop.js';
import { hasReplaceableIterator, onceChanged, walkedElement } from './written-iteration.js';

type Node = Record<string, any>;

/**
 * Makes `loop`, a loop `walkCollection` wrote (collection-loop.ts), walk what the program iterates the collection with when it replaced the method:
 * `__other` is that walk, `undefined` when there is none.
 */
export function followReplacedMethod(loop: Node, context: TypeInferenceContext<any>, infer: InferNode): void
{
    const statements = loop['statements'] as Node[];
    const [declared, walk, repeated] = statements as [Node, Node, Node];
    const collection = declared['initializer'] as ExpressionLite;
    // (`keys()`, `values()` and `entries()` are methods like any other)
    const collected = context.getType(collection), sees = loop['walkedMethod'] ? seesReplacedMethods : seesReplacedIterators;
    if (!collected || !sees(context) || !hasReplaceableIterator(collected, context))
        return;
    const loc = loop['loc'];
    const at = <T extends object>(node: T): T => Object.assign(node, { loc });
    const name = (id: string) => at(new ParameterExpression(id)) as unknown as ExpressionLite;
    const element = elementOf(loop);
    const type = isJavaScriptModule(context) ? anyType : elementTypeOf(loop, context, infer);
    if (!type)
        return;
    const either = (other: ExpressionLite, own: ExpressionLite) => at(new TernaryExpression(name('__isOther') as never, TernaryOperator.Question, other as never, own as never));
    statements.splice(1, 1, { ...walk, name: '__other', initializer: onceChanged(replacedIterationCall('begin', name('__source'), at(new ConstantExpression(loop['walkedMethod'])) as never, loc) as ExpressionLite, loc) },
        // (asked once: a comparison of two `any` is a call)
        { ...walk, name: '__isOther', initializer: { type: 'binary', operator: '!==', left: name('__other'), right: name('undefined'), loc } }, walk);
    repeated['condition'] = either(iterationCall('advance', name('__other'), loc) as ExpressionLite, repeated['condition']);
    // (what is read by its place in an `any` is read by its place in both)
    const read = element['initializer'] as ExpressionLite;
    const own = isJavaScriptModule(context) && read.type === ExpressionType.CallExpression ? at(new AsExpression(read, anyType)) as unknown as ExpressionLite : read;
    element['initializer'] = either(walkedElement(name('__other'), type, loc), own);
}
