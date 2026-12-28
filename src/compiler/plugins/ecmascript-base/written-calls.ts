import { CallExpression, ConstantExpression, ParameterExpression } from '../../../parser/expressions/index.js';
import { ExpressionType } from '../../../parser/expressions/expression-type.js';
import type { ExpressionLite } from '../../../parser/expressions/expression.js';
import { NATIVE_DIRECTIVE } from '../../../parser/string-cursor.js';
import type { Located } from '../../../shared/extensions.js';
import { isRuntimeSource } from '../../../shared/source-root.js';
import { builtinValueOf, replacedMethods, templateOf } from '../../runtime-classes.js';
import type { WrittenCall } from '../../semantic/plugins/type-inference/_written-call.js';
import type { TypeInferenceContext } from '../../semantic/plugins/type-inference.js';
import { anonymousFunction } from '../../semantic/plugins/type-inference/_anonymous-function.js';
import { resolveTypeReference } from '../../semantic/plugins/type-inference/_implicit-casts.js';
import { isJavaScriptModule } from '../../semantic/plugins/type-inference/_javascript.js';
import { iteratorUsesOf, namesPrototype } from '../../semantic/plugins/resolve-import/_prototype-use.js';
import { widen } from '../../semantic/plugins/type-inference/_narrowing.js';
import type { Type } from '../../semantic/plugins/type-inference/_types.js';

type Call = Located & CallExpression<any, any>;
/** infers a node; gives the node that stands for it from then on */
export type InferNode = (node: ExpressionLite) => ExpressionLite;
type Noted = { writtenCall?: WrittenCall | undefined; compilerCall?: boolean; ownMethod?: boolean };

/** the built-in whose prototype gives a value of this type its methods, by the names the types have */
const owners: Record<string, string> = { string: 'String', ECMAScriptString: 'String', number: 'Number', boolean: 'Boolean', symbol: 'Symbol', bigint: 'BigInt', TypedArray: 'Uint8Array' };
const primitives = new Set(['String', 'Number', 'Boolean', 'Symbol', 'BigInt']);
/** their typed calls go through the table of the class, where the program's function takes the place of the method (replaced-collection-calls.tsn) */
const withTable = new Set(['Map', 'Set', 'WeakMap', 'WeakSet']);
const inTable = new Set(['get', 'has', 'clear', 'forEach']);
const givesIterator = new Set(['keys', 'values', 'entries']);
/** (that function does not know whether its result is read: any result will do there) */
const inTableUnread = new Set(['set', 'add', 'delete']);

function nameOf(type: Type<any>): string | undefined
{
    if (type.kind === 'typeRef')
        return type.base?.kind === 'class' ? type.base.name : type.name;
    return type.kind === 'primitive' || type.kind === 'class' ? type.name : undefined;
}

function ownerOf(type: Type<any>): string | undefined
{
    if (type.kind === 'literal')
        return ownerOf(type.parent as Type<any>);
    const name = nameOf(type);
    const owner = name ? owners[templateOf(name)] ?? templateOf(name) : undefined;
    return owner && builtinValueOf(owner)?.prototype ? owner : undefined;
}

/** whether code of this file calls what the program puts in the prototypes: not in a program that reaches none, nor in a file of the runtime */
export function seesReplacedMethods(context: TypeInferenceContext<any>): boolean
{
    return !!replacedMethods() && reachesPrototype(context) && !isNativeFile(context);
}

function modulesOf(context: TypeInferenceContext<any>): object | undefined
{
    return (context.executedPhases.resolveImport as unknown as { options?: { compiledModules?: object } } | undefined)?.options?.compiledModules;
}

function reachesPrototype(context: TypeInferenceContext<any>): boolean
{
    return namesPrototype(modulesOf(context));
}

/** whether code of this file iterates a built-in value with what the program puts in the prototypes: not in a program that cannot name an iterator either */
export function seesReplacedIterators(context: TypeInferenceContext<any>): boolean
{
    return seesReplacedMethods(context) && replacedMethods()!.mayReplaceIterator(iteratorUsesOf(modulesOf(context)));
}

/** whether the methods of a value of this type, no primitive and no array, come from a built-in prototype */
export function isReplaceableOwner(type: Type<any>): boolean
{
    const owner = ownerOf(type);
    return !!owner && !primitives.has(owner);
}

/** whether the table of the class is enough for a call of `method` */
function tableUse(owner: string | undefined, type: Type<any>, method: string): WrittenCall['throughTable']
{
    if (!owner || !withTable.has(owner))
        return undefined;
    // (an integer is passed as it is: the function in the table takes slots)
    const types = (type as { typeArgs?: Type<any>[] }).typeArgs ?? [];
    if (types.some(argument => argument.kind === 'native') || /\$([iu]\d+|f\d+|float|double)(\$|$)/.test(nameOf(type) ?? ''))
        return undefined;
    return inTable.has(method) ? 'always' : inTableUnread.has(method) ? 'unread' : undefined;
}

function parsedFile(context: TypeInferenceContext<any>): { sourceFileName?: string; sourceText?: string } | undefined
{
    return context.executedPhases.parse as unknown as { sourceFileName?: string; sourceText?: string } | undefined;
}

const nativeFiles = new WeakMap<object, boolean>();

/** a file of the runtime, or one that says `'use native'`: its calls are those of the runtime's own functions */
function isNativeFile(context: TypeInferenceContext<any>): boolean
{
    const parsed = parsedFile(context);
    if (!parsed)
        return false;
    let native = nativeFiles.get(parsed);
    if (native === undefined)
    {
        const text = parsed.sourceText ?? '';
        native = isRuntimeSource(parsed.sourceFileName ?? '') || text.includes('use native') && NATIVE_DIRECTIVE.exec(text) !== null;
        nativeFiles.set(parsed, native);
    }
    return native;
}

function isRuntimeNode(expression: Call): boolean
{
    const file = (expression.loc as { start?: { source?: string | undefined } } | undefined)?.start?.source;
    return !!file && isRuntimeSource(file);
}

/** whether a value of this type is an object that has its text from its prototypes: an array, a collection, a plain object or an instance of a class that is not native */
function convertsByMethods(written: Type<any>, isArrayLike: (type: Type<any>) => boolean, context: TypeInferenceContext<any>): boolean
{
    // (`o: Point`: what the name stands for)
    const type = written.kind === 'typeRef' && !written.base ? resolveTypeReference(written, context) ?? written : written;
    if (type.kind === 'object' || type.kind === 'function' || isArrayLike(widen(type) as Type<any>))
        return true;
    const held = type.kind === 'typeRef' ? type.base : type;
    if (held?.kind === 'class' && held.native === false)
        return true;
    return isReplaceableOwner(type);
}

/**
 * Notes on `expression`, a call of a method of a built-in value, what the program wrote, before inference writes it with other functions: the backend then calls
 * what the program put in the prototype, if it did. `receiverType` is the type of the receiver without `undefined`.
 */
export function noteWrittenCall(expression: Call, receiverType: Type<any> | undefined, isArrayLike: (type: Type<any>) => boolean, context: TypeInferenceContext<any>): void
{
    const noted = expression as unknown as Noted;
    if (noted.writtenCall || noted.compilerCall || !receiverType || !replacedMethods() || expression.method.type !== ExpressionType.ConstantExpression)
        return;
    // (nothing can be replaced in a program that reaches no prototype: its calls stay as they are)
    if (!reachesPrototype(context))
        return;
    const method = (expression.method as ConstantExpression<string>).value;
    if ((expression as { textOfValue?: boolean }).textOfValue)
    {
        // (a primitive is its text, whatever its prototype holds)
        if (!isNativeFile(context) && !isRuntimeNode(expression) && convertsByMethods(receiverType, isArrayLike, context))
            noted.writtenCall = { method, order: 'direct', asText: true };
        return;
    }
    if (typeof method !== 'string' || !isArrayLike(widen(receiverType) as Type<any>) && !ownerOf(receiverType))
        return;
    if (isNativeFile(context))
    {
        // (the runtime's own calls are left as they are: `new Map(pairs)` calls the `set` of the program)
        if (withTable.has(ownerOf(receiverType) ?? '') && !isRuntimeSource(parsedFile(context)?.sourceFileName ?? ''))
            Object.assign(noted, { ownMethod: true, unimported: true });
        return;
    }
    // `String.fromCharCode(..)`: a function of the built-in, not of its values
    const source = expression.source as unknown as ExpressionLite | undefined;
    if (source?.type === ExpressionType.ParameterExpression && builtinValueOf((source as ParameterExpression<any>).name))
        return;
    // (the copy of a generic class of the runtime is inferred with the file that uses it)
    if (isRuntimeNode(expression))
        return;
    // (plain JavaScript has no type to keep, but an iterator of a collection cannot be read as `any`: nothing in it says what its slots hold)
    if (isJavaScriptModule(context) && !(withTable.has(ownerOf(receiverType) ?? '') && givesIterator.has(method)))
    {
        noted.writtenCall = { method, order: 'direct', anyResult: true };
        return;
    }
    const throughTable = tableUse(ownerOf(receiverType), receiverType, method);
    if (throughTable !== 'always')
        noted.writtenCall = { method, order: 'direct', throughTable };
}

/** `rewritten` stands for `expression`: the place in it of what was written */
export function moveWrittenCall(expression: Call, rewritten: Call, order: WrittenCall['order']): void
{
    const written = (expression as unknown as Noted).writtenCall;
    if (written)
        (rewritten as unknown as Noted).writtenCall = { method: written.method, order, ...(written.anyResult ? { anyResult: true } : {}), ...(written.asText ? { asText: true } : {}) };
    else
        (rewritten as unknown as Noted).compilerCall = true;
}

/** the arguments of `expression` are about to be replaced: keeps those the program wrote, constants and names, which can be evaluated again */
export function keepWrittenArguments(expression: Call, infer: InferNode): void
{
    const written = (expression as unknown as Noted).writtenCall;
    if (!written || written.order !== 'direct')
        return;
    written.order = 'kept';
    written.arguments = (expression.arguments as unknown as ExpressionLite[]).map(argument => infer(copyOf(argument)));
}

/** the backend has no way to evaluate what was written once: the call is the one compiled here, whatever the program puts in the prototype */
export function forgetWrittenCall(expression: Call): void
{
    delete (expression as unknown as Noted).writtenCall;
}

/** a call inference wrote, which the program did not */
export function compilerCall<T extends object>(call: T): T
{
    (call as Noted).compilerCall = true;
    return call;
}

export function isWrittenCall(expression: Call): boolean
{
    return !!(expression as unknown as Noted).writtenCall;
}

function copyOf(node: ExpressionLite): ExpressionLite
{
    const copy = node.type === ExpressionType.ConstantExpression ? new ConstantExpression((node as ConstantExpression<any>).value) : new ParameterExpression((node as ParameterExpression<any>).name);
    return Object.assign(copy, { loc: (node as Partial<Located>).loc }) as unknown as ExpressionLite;
}

/** whether `node` can be evaluated a second time: a constant or a name */
export function isRepeatable(node: ExpressionLite): boolean
{
    return node.type === ExpressionType.ConstantExpression || node.type === ExpressionType.ParameterExpression;
}

/**
 * What `result` makes of the receiver, for a call the program wrote that is no call once compiled (`flag.toString()`): the call of a function that gives it,
 * so that the backend finds the receiver. Without a noted call, `result` itself.
 */
export function asWrittenFunction(expression: Call, receiver: ExpressionLite, receiverType: Type<any>, result: (value: ExpressionLite) => ExpressionLite): ExpressionLite
{
    if (!isWrittenCall(expression))
        return result(receiver);
    const parameter = Object.assign(new ParameterExpression('$a'), { loc: expression.loc }) as unknown as ExpressionLite;
    const call = Object.assign(new CallExpression(undefined as never, anonymousFunction(['$a'], widen(receiverType), result(parameter), expression.loc) as never, [receiver] as never, false), { loc: expression.loc }) as unknown as Call;
    moveWrittenCall(expression, call, 'listed');
    return call as unknown as ExpressionLite;
}
