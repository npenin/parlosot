/**
 * A toy second language (S-expressions, nothing of TypeScript), used by `toy-language.test.ts` to check that a language
 * needs only an extension. It imports only the package's public entry points: keep it that way. Where they lack a type,
 * it says `any` (see the todo test).
 *
 *     ; comment
 *     (def square (x) (* x x))
 *     (print (+ (square 4) 2))
 */
import type { Extension } from 'compiler';
import { createLLVMExtension } from 'compiler/llvm';

const i32 = { kind: 'i32' };
const bytes = { kind: 'ptr', to: { kind: 'i8' } };
const operators: Record<string, string> = { '+': 'add', '-': 'sub', '*': 'mul' };

/** a word of the language: everything up to a space or a parenthesis */
const word = /[^\s();]+/y;

function readWord(source: any, context: any): string | undefined
{
    source.skipWhitespaceAndComments(context.tokens);
    return source.exec(word)?.[0];
}

function expect(source: any, context: any, text: string): boolean
{
    source.skipWhitespaceAndComments(context.tokens);
    if (source.read(text))
        return true;
    context.reportUnrecoverableError(`expected '${text}'`, source.getPosition());
    return false;
}

/** `(def name (params) body)` and `(print value)`; `declaration` is the mode the parser reads a program's statements in */
const statementParser = {
    initializeParser(parser: any): void
    {
        // (a block comment too: with none, the parser builds an empty comment regex and never stops, see ROADMAP.md)
        parser.setComments([';'], [['#|', '|#']]);
    },
    can_parse(source: any, context: any): boolean
    {
        return context.currentMode === 'declaration' && source.char === '(';
    },
    parse(source: any, context: any, parser: any): any
    {
        const start = source.getPosition();
        source.read('(');
        const head = readWord(source, context);
        const form = () => parser.parseInMode('toy-form', source, context).output;
        let node: object;
        if (head === 'def')
        {
            const name = readWord(source, context);
            if (!expect(source, context, '('))
                return context;
            const parameters: string[] = [];
            for (let parameter = readWord(source, context); parameter; parameter = readWord(source, context))
                parameters.push(parameter);
            if (!expect(source, context, ')'))
                return context;
            node = { statementKind: 'toy-def', name, parameters, body: form() };
        }
        else if (head === 'print')
            node = { statementKind: 'toy-print', value: form() };
        else
            return context.reportUnrecoverableError(`unknown statement '${head}'`, start);
        if (!expect(source, context, ')'))
            return context;
        return context.pass({ ...node, loc: { start, end: source.getPosition() } });
    },
};

/** a number, a parameter name, or `(operator-or-function argument...)` */
const formParser = {
    can_parse(_source: any, context: any): boolean
    {
        return context.currentMode === 'toy-form';
    },
    parse(source: any, context: any, parser: any): any
    {
        source.skipWhitespaceAndComments(context.tokens);
        if (!source.read('('))
        {
            const text = readWord(source, context);
            if (!text)
                return context.reportUnrecoverableError('expected a value', source.getPosition());
            return context.pass(/^-?\d+$/.test(text) ? { type: 'toy-int', value: Number(text) } : { type: 'toy-name', name: text });
        }
        const head = readWord(source, context);
        const operands: unknown[] = [];
        for (source.skipWhitespaceAndComments(context.tokens); !source.eof && source.char !== ')'; source.skipWhitespaceAndComments(context.tokens))
        {
            const operand = parser.parseInMode('toy-form', source, context);
            if (!operand.success)
                return context;
            operands.push(operand.output);
        }
        if (!expect(source, context, ')'))
            return context;
        return context.pass({ type: 'toy-apply', head, operands });
    },
};

/** emit plugin for the nodes of one kind */
function emitter(kind: string, emit: (node: any, context: any, root: any) => unknown)
{
    return {
        can_emit: (node: any): boolean => node.statementKind === kind || node.type === kind,
        emit: (node: any, context: any, root: any): any => context.pass(emit(node, context, root)),
    };
}

let temporary = 0;
const ssa = (type: object) => ({ kind: 'ssa', name: `t${temporary++}`, type });

function call(context: any, name: string, type: object, args: any[], variadic = false): any
{
    const result = ssa(type);
    const parameters: { name: string; type: object }[] = args.map((arg, index) => ({ name: `a${index}`, type: arg.type }));
    if (variadic)
        parameters.splice(1, parameters.length, { name: 'rest', type: { kind: 'vararg' } });
    context.currentBlock.instructions.push({ kind: 'call', result: result.name, type, func: { kind: 'var', name, type: { kind: 'function', returnType: type, parameters } }, args });
    return result;
}

const emitters = [
    emitter('program', (node, context, root) =>
    {
        const format = { kind: 'array', elementType: { kind: 'i8' }, count: 4 };
        context.module.globals.push({ kind: 'global', name: 'toy.format', isConst: true, type: format, value: { kind: 'const-string', value: '%d\n\0', type: format } });
        context.module.functions.push({ kind: 'function', name: 'printf', returnType: i32, parameters: [{ name: 'format', type: bytes }, { name: 'rest', type: { kind: 'vararg' } }], blocks: [] });
        for (const statement of node.statements)
            root.emit(statement, context, root);
    }),
    emitter('toy-def', (node, context, root) =>
    {
        const main = context.currentBlock;
        const func = context.createFunction(`toy.${node.name}`, i32, ...node.parameters.map((name: string) => ({ name, type: i32 })));
        context.currentBlock = func.blocks[0];
        context.currentBlock.instructions.push({ kind: 'ret', value: root.emit(node.body, context, root).output });
        context.currentBlock = main;
    }),
    emitter('toy-print', (node, context, root) =>
    {
        const value = root.emit(node.value, context, root).output;
        call(context, 'printf', i32, [{ kind: 'var', name: 'toy.format', type: bytes }, value], true);
    }),
    emitter('toy-int', node => ({ kind: 'const-int', value: node.value, type: i32 })),
    emitter('toy-name', node => ({ kind: 'ssa', name: node.name, type: i32 })),
    emitter('toy-apply', (node, context, root) =>
    {
        const operands = node.operands.map((operand: unknown) => root.emit(operand, context, root).output);
        const op = operators[node.head];
        if (!op)
            return call(context, `toy.${node.head}`, i32, operands);
        return operands.reduce((left: unknown, right: unknown) =>
        {
            const result = ssa(i32);
            context.currentBlock.instructions.push({ kind: 'binop', op, result: result.name, type: i32, left, right });
            return result;
        });
    }),
];

export const ToyExtension: Extension<any> = {
    metadata: { name: 'toy', version: '1.0.0', description: 'S-expression toy language' },
    phases: [{ name: 'parse', enabled: true }, { name: 'emit', enabled: true }],
    plugins: [statementParser, formParser, ...emitters] as any,
};

/** the LLVM backend without any language: the root of `emit` and the renderers, picked out of the public LLVM extension */
// (a new one for each compile: a root is bound to the loader that first initialized it)
export const createToyBackend = (): Extension<any> => ({
    metadata: { name: 'toy-llvm-backend', version: '1.0.0' },
    plugins: createLLVMExtension('full').plugins.filter((plugin: any) => plugin.phaseRoot === 'emit' || 'can_llvm-serialize' in plugin),
});
