/**
 * Typing of generators: what `yield` hands out, and the shape of the object a `function*` call returns.
 */
import path from 'node:path';
import { nextInModule } from '../../../../pipeline/module-counters.js';
import { extendWalker } from '../../../../pipeline/types.js';
import { augmentResults } from '../../../../pipeline/runner.js';
import type { Located, LocatedASTNode } from '../../../../shared/extensions.js';
import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import type { YieldStatement } from '../../../plugins/statements/yield-statement.js';
import type { TypeInferenceAnalyzer, TypeInferenceContext } from '../type-inference.js';
import { widen } from './_narrowing.js';
import { typesEqual } from './_type-match.js';
import { anyType, type Type } from './_types.js';

export class TypeInferenceYieldStatementWalkerPlugin
    extends extendWalker<'inferType', TypeInferenceContext<any>, LocatedASTNode, Located & YieldStatement, LocatedASTNode, LocatedASTNode, Located & ExpressionLite, TypeInferenceAnalyzer<any>>('inferType',
        function (node: LocatedASTNode): node is Located & YieldStatement
        {
            return 'statementKind' in node && node.statementKind === 'yield';
        },
        function (statement: Located & YieldStatement, context: TypeInferenceContext<any>, walker: TypeInferenceAnalyzer<any>)
        {
            const value = walker.inferType(statement.value as unknown as LocatedASTNode, context, walker);
            augmentResults(context, value);
            if (value.success && value.output)
                statement.value = value.output as unknown as ExpressionLite;
            const frame = context.functionStack?.at(-1) as { isGenerator?: boolean; yields?: Type<any>[] } | undefined;
            if (!frame?.isGenerator)
                return context.reportRecoverableError("'yield' can only be used in a 'function*'", statement.loc) as never;
            const type = widen(context.getType(statement.value));
            if (type)
                frame.yields!.push(type.kind === 'literal' ? type.parent as Type<any> : type);
            return context;
        })
{
}

/**
 * The class of a generator: `__Gen_name` for a named function of the module; a nested function, an expression or a method
 * (`nested`, or a name that is no identifier) also gets its module and a number, as such names repeat.
 */
export function generatorName(functionName: string, nested: boolean, modulePath: string): string
{
    if (!nested && /^[A-Za-z_$][\w$]*$/.test(functionName))
        return `__Gen_${functionName}`;
    const clean = (text: string) => text.replace(/[^A-Za-z0-9_]/g, '_');
    // (two modules may have one file name: a hash of the path tells them apart)
    let hash = 0;
    for (let i = 0; i < modulePath.length; i++)
        hash = (hash * 31 + modulePath.charCodeAt(i)) % 1000000007;
    const slug = `${clean(path.basename(modulePath).replace(/\.[^.]*$/, ''))}${hash}`;
    // (`anonymous<..>` holds a random id)
    return `__Gen_${slug}_${functionName.startsWith('anonymous<') ? '' : clean(functionName)}_${nextInModule('generator')}`;
}

/** the element type of a generator: what all its `yield`s share, `any` when they differ */
export function yieldedType(yields: Type<any>[]): Type<any>
{
    const first = yields[0];
    return first && yields.every(type => type === first || typesEqual(type, first)) ? first : anyType as Type<any>;
}

