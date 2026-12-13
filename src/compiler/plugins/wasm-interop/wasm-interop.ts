/**
 * `@wasmInterop("module")`: a function the wasm guest can import (wasm3 raw function).
 *
 * The decorator generates, after the function, the C-callable trampoline wasm3 wants (`m3ApiRawFunction`'s shape: it reads the
 * arguments from the wasm stack `_sp`, writes the result at `_sp[0]`, returns null or a trap message) and remembers the
 * import (module, name, wasm signature). `wasmImports("module", runtimeModule);` links the imports of that module that were
 * declared above it in the program (one `m3_LinkRawFunction` each), as `L[]` did in C.
 */

import { Token } from '../../../parser/helpers/token.js';
import type { ParseContext, Parser, StringCursor } from '../../../parser/parser.js';
import type { ExpressionLite } from '../../../parser/expressions/expression.js';
import type { BlockStatement, Statement } from '../../../parser/statements/index.js';
import type { StatementParserPlugin } from '../../../shared/statement-plugin.js';
import type { ASTNode, Located } from '../../../shared/extensions.js';
import { decoratorRegistry, parseGenerated, type DecoratorHandler } from '../statements/decorator.js';
import { fileURLToPath } from 'node:url';

/** the wasm value types a host function can take or return, with their signature letter */
const valueTypes: { [name: string]: string } = { i32: 'i', u32: 'i', i64: 'I', u64: 'I' };

/** the runtime source the generated code uses (next to `src/`, as the string runtime is: AGENTS.md rule 10) */
const guestSource = fileURLToPath(new URL('../../../../src/wasm/guest.tsn', import.meta.url));

interface WasmImport
{
    readonly module: string;
    readonly name: string;
    readonly signature: string;
    readonly trampoline: string;
}

/** what one parser has seen: the imports declared so far, and the files that already import the runtime */
class WasmInteropState
{
    readonly imports: WasmImport[] = [];
    readonly importedIn = new Set<string>();
}

const states = new WeakMap<object, WasmInteropState>();

function stateOf(parser: object): WasmInteropState
{
    let state = states.get(parser);
    if (!state)
    {
        state = new WasmInteropState();
        states.set(parser, state);
    }
    return state;
}

/** a type as the parser writes it: a named one (`void`, a class) or a native one (`u32`) */
interface TypeNode { kind?: string; name?: string; native?: { kind?: string } }

interface FunctionNode
{
    readonly name: string;
    readonly parameters: readonly { name: string; declaredType?: TypeNode }[];
    readonly returnType?: TypeNode | undefined;
}

const typeName = (type: TypeNode | undefined) => type?.name ?? type?.native?.kind;
const isGuestCall = (parameter: FunctionNode['parameters'][number]) => typeName(parameter.declaredType) === 'GuestCall';

function inspect(node: ASTNode, args: readonly unknown[]): { fn: FunctionNode; module: string; name: string; hasCall: boolean; signature: string } | string
{
    const fn = node as unknown as FunctionNode;
    const [module, importName] = args;
    if (typeof module !== 'string' || (importName !== undefined && typeof importName !== 'string') || args.length > 2)
        return `@wasmInterop takes the module name and, optionally, the import name: @wasmInterop("env") or @wasmInterop("env", "dd_send")`;

    const hasCall = fn.parameters.length > 0 && isGuestCall(fn.parameters[0]!);
    const values = hasCall ? fn.parameters.slice(1) : fn.parameters;
    let signature = '';
    for (const parameter of values)
    {
        const letter = valueTypes[typeName(parameter.declaredType) ?? ''];
        if (!letter)
            return `@wasmInterop function '${fn.name}': parameter '${parameter.name}' must be i32, u32, i64 or u64 (a GuestCall may come first), not '${typeName(parameter.declaredType) ?? '?'}'`;
        signature += letter;
    }
    const returned = typeName(fn.returnType);
    const result = returned === undefined || returned === 'void' ? '' : valueTypes[returned];
    if (result === undefined)
        return `@wasmInterop function '${fn.name}' must return void, i32, u32, i64 or u64, not '${returned}'`;
    return { fn, module, name: (importName as string | undefined) ?? fn.name, hasCall, signature: `${result || 'v'}(${signature})` };
}

/** the registration of `@wasmInterop` for a parser: needs the decorators extension (it owns the registry) */
export function registerWasmInterop(parser: object): void
{
    const state = stateOf(parser);
    const handler: DecoratorHandler = {
        name: 'wasmInterop',
        appliesTo: ['function'],
        check(node, args)
        {
            const checked = inspect(node, args);
            return typeof checked === 'string' ? checked : undefined;
        },
        expand(node, args, fileName)
        {
            const checked = inspect(node, args) as Exclude<ReturnType<typeof inspect>, string>;
            const { fn, module, name, hasCall, signature } = checked;
            const values = hasCall ? fn.parameters.slice(1) : fn.parameters;
            const hasResult = !signature.startsWith('v');

            // the wasm stack, as a struct: the result's slot first (if any), then one 8-byte slot per argument
            const fields = [...(hasResult ? ['r0: u64;'] : []), ...values.map((_, i) => `a${i}: u64;`)].join(' ');
            const arguments_ = [...(hasCall ? ['__wasmCall'] : []), ...values.map((parameter, i) => `frame.a${i} as ${typeName(parameter.declaredType)}`)];
            const invoke = `${fn.name}(${arguments_.join(', ')})`;
            const trampoline = `__wasm_${fn.name}`;

            const header = state.importedIn.has(fileName ?? '') ? '' :
                `import { startGuestCall as __wasmStart, endGuestCall as __wasmEnd, m3_LinkRawFunction as __m3Link } from ${JSON.stringify(guestSource)};\n`;
            state.importedIn.add(fileName ?? '');
            state.imports.push({ module, name, signature, trampoline });

            return `${header}native class __WasmFrame_${fn.name} { ${fields} }
native function ${trampoline}(runtime: ptr, context: ptr, sp: ptr, memory: ptr): cstring
{
    const frame = sp as __WasmFrame_${fn.name};
${hasCall ? '    const __wasmCall = __wasmStart(runtime, memory);\n' : ''}    ${hasResult ? `frame.r0 = ${invoke} as u64;` : `${invoke};`}
    return ${hasCall ? '__wasmEnd(__wasmCall)' : '0 as cstring'};
}
`;
        },
    };
    decoratorRegistry(parser).register(handler);
}

const wasmImportsToken = new Token('wasmImports');

/** `wasmImports("module", runtimeModule);` */
export class WasmImportsPlugin<TType> implements StatementParserPlugin<Statement, TType>
{
    initializeParser(parser: Parser<TType>): void
    {
        wasmImportsToken.registerKeyword(parser);
        registerWasmInterop(parser);
    }

    can_parse(source: StringCursor, context: ParseContext, parser: Parser<TType>, previous?: Located & ExpressionLite): boolean
    {
        return !previous && context.currentMode === 'statements' && wasmImportsToken.can_parse(source, /\s*\(/);
    }

    parse(source: StringCursor, context: ParseContext, parser: Parser<TType>)
    {
        source.skipWhitespaceAndComments(context.tokens);
        const start = source.getPosition();
        wasmImportsToken.parse(source);
        source.skipWhitespaceAndComments(context.tokens);
        if (!source.read('('))
            return context.reportUnrecoverableError(`Expected '(' after wasmImports`, source.getPosition());
        source.skipWhitespaceAndComments(context.tokens);
        const quote = source.char;
        const module = quote === '"' || quote === "'" ? source.exec(quote === '"' ? /"([^"]*)"/ : /'([^']*)'/)?.[1] : undefined;
        if (module === undefined)
            return context.reportUnrecoverableError(`wasmImports takes the wasm module name as a string: wasmImports("env", module)`, source.getPosition());
        source.skipWhitespaceAndComments(context.tokens);
        if (!source.read(','))
            return context.reportUnrecoverableError(`wasmImports takes the wasm3 module to link into: wasmImports("env", module)`, source.getPosition());

        // the wasm3 module is whatever expression the program writes: its text is reused as it is
        source.skipWhitespaceAndComments(context.tokens);
        const textStart = source.offset;
        context.enterMode('expressions');
        const target = parser.parseWithPostfix<ExpressionLite>(source, context, 1);
        context.exitMode('expressions');
        if (!target.success)
            return context.reportUnrecoverableError(`Expected the wasm3 module in wasmImports`, source.getPosition());
        const targetText = source.string.slice(textStart, source.offset).trim();
        source.skipWhitespaceAndComments(context.tokens);
        if (!source.read(')'))
            return context.reportUnrecoverableError(`Expected ')' after wasmImports(...)`, source.getPosition());
        parser.tryReadEndOfStatement(source);

        const imports = stateOf(parser).imports.filter(i => i.module === module);
        if (imports.length === 0)
            return context.reportUnrecoverableError(`wasmImports("${module}", ...): no @wasmInterop("${module}") function is declared above`, start);
        const text = imports.map(i => `__m3Link(${targetText}, ${JSON.stringify(module)}, ${JSON.stringify(i.name)}, ${JSON.stringify(i.signature)}, ${i.trampoline});`).join('\n');
        const statements = parseGenerated(parser, text, `<wasmImports ${module}>`);
        if (typeof statements === 'string')
            return context.reportUnrecoverableError(`wasmImports("${module}") generated code that does not compile: ${statements}\n${text}`, start);
        return context.pass({ statementKind: 'block', statements, loc: { start, end: source.getPosition() } } as Located & BlockStatement);
    }
}
