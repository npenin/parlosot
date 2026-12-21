import { builtInType } from './_types.js';
import type { PipelineContext } from '../../../../pipeline/types.js';

/**
 * Whether the module being inferred is plain JavaScript (`.js`). There a value whose type cannot be inferred is `any`
 * (a tagged box checked at run time), as JavaScript itself has it; in `.tsn` it stays an error to fix in the source.
 */
export function isJavaScriptModule(context: PipelineContext<any>): boolean
{
    const source = (context.executedPhases.parse as unknown as { sourceFileName?: string } | undefined)?.sourceFileName;
    return !!source && /\.[cm]?js$/.test(source);
}

/**
 * Whether the marked name (`builtinValue`, resolve-import/builtin-values.ts) means the built-in here: no declaration of the program hides it.
 */
export function isGlobalName(context: { lookupVariable(name: string): { isExternal?: boolean; type?: unknown } | undefined }, name: string): boolean
{
    const variable = context.lookupVariable(name);
    return !variable || !!variable.isExternal || variable.type === builtInType(name, undefined);
}
