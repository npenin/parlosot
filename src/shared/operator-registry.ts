import { heldReference } from '../parser/expressions/held-reference-expression.js';
import type { InfixOperator, Operator, Type } from "../compiler/semantic/plugins/type-inference/_types.js";
import { Token } from "../parser/helpers/token.js";
import type { Parser, StringCursor } from "../parser/parser.js";
import type { CompilerExtension, Located } from "./extensions.js";
import type { AssignmentExpression } from "../parser/expressions/assignment-expression.js";
import { ExpressionType, type ExpressionLite } from "../parser/expressions/index.js";
import type { TypeInferenceContext } from "../compiler/semantic/plugins/type-inference.js";
import type { CompilationOptions } from "../compiler/index.js";

/** text that ends with an operand: a name, a number, a closing bracket or a string */
const endsWithOperand = /[\w$)\]'"`]\s*$/;

/** what the registry keeps per token (not generic: a generic alias as an array element has no lowering yet) */
type RegistryEntry = { token: Token, follow?: RegExp | undefined, operators: Operator<any>[] };

export type MatchingOperator<Kind, TOperator extends Operator<Kind> = Operator<Kind>> = { token: Token, follow?: RegExp | undefined, operators: TOperator[] }

/** the `narrow` hook of an operator (see `BaseOperator.narrow`) */
type NarrowHook = (leftType: Type<any>, rightType: Type<any> | undefined, leftKey: PropertyKey | undefined, rightKey: PropertyKey | undefined) => Type<any> | undefined;

/** the `replace` hook of an operator: hands back the node that stands for the operation */
type ReplaceHook = (context: TypeInferenceContext<any>, left: ExpressionLite, right: ExpressionLite) => ExpressionLite;

export function operatorPlugin<Kind>(...operators: Operator<Kind>[]): CompilerExtension<Kind>
{
    return operatorPluginOf(operators);
}

/** `operatorPlugin` for an array of operators (no call spread in the natively compiled dialect) */
export function operatorPluginOf<Kind>(operators: Operator<Kind>[]): CompilerExtension<Kind>
{
    return {
        initializeOptions(options: CompilationOptions<Kind>)
        {
            options.operators!.registerAll(operators);
        }
    }
}

/**
 * Central store for every operator declaration — built-in AND, eventually,
 * user-declared ones (see the bottom of this file). Two things query it:
 *
 *  - The PARSER, to know precedence/associativity/parsingModes for a symbol
 *    it just saw at the cursor, before it knows which specific overload
 *    (arg types) will end up matching. That's a property of the SYNTAX
 *    (how tight `+` binds), not of any one overload.
 *
 *  - TYPE INFERENCE, to get the full candidate list for findOverload once
 *    both operand types are known.
 *
 * Keyed by (symbol, type) rather than symbol alone because the same symbol
 * can be genuinely different operators depending on position — unary `-`
 * (prefix) and subtraction `-` (infix) don't share a precedence, an
 * associativity, or an overload set, even though they share a token.
 */
export class OperatorRegistry<Kind>
{
    constructor(private readonly assignmentOperator: string) { }

    private readonly bySymbolAndType = new Map<string, Operator<Kind>[]>();
    private readonly byMode = new Map<string, RegistryEntry[]>();

    // FIX: previously only the assignment operator's SYMBOL was stored, so
    // compound-assignment derivation (below) had no way to read its actual
    // precedence/associativity/parsingModes — it fell back to spreading the
    // UNDERLYING operator's values instead, which is wrong (`+=` needs
    // assignment's precedence, not `+`'s). Captured once, the first time the
    // real `=` declaration is registered.
    private assignmentOperatorDecl: Operator<Kind> | undefined;

    private key(symbol: string, type: Operator<Kind>["type"]): string
    {
        return `${type}:${symbol}`;
    }

    // what `getAllForSymbol` answered, until the next registration (the type checker asks for the same few symbols again and again)
    private readonly bySymbolCache = new Map<string, Operator<Kind>[]>();

    /** the symbols that follow an operand and hold a '/' after their first character (`~/`), longest first */
    private readonly slashSymbols: string[] = [];

    /**
     * Where the operator symbol ends whose '/' is at `offset` of `text`, or -1 when that '/' belongs to none.
     * Only an operator that follows an operand counts: after a prefix operator a '/' starts a regex literal.
     * (a symbol that starts with the '/' is not looked for: the caller knows a division from its operand)
     */
    endOfSymbolWithSlash(text: string, offset: number): number
    {
        for (const symbol of this.slashSymbols)
        {
            for (let index = symbol.indexOf('/', 1); index > 0; index = symbol.indexOf('/', index + 1))
            {
                const start = offset - index;
                if (start > 0 && text.startsWith(symbol, start) && endsWithOperand.test(text.slice(Math.max(0, start - 64), start)))
                    return start + symbol.length;
            }
        }
        return -1;
    }

    register(op: Operator<Kind>): void
    {
        this.bySymbolCache.clear();
        if ((op.type === 'infix' || op.type === 'suffix') && op.operator.indexOf('/', 1) > 0 && !this.slashSymbols.includes(op.operator))
        {
            this.slashSymbols.push(op.operator);
            this.slashSymbols.sort((left, right) => right.length - left.length);
        }
        const k = this.key(op.operator, op.type);
        const list = this.bySymbolAndType.get(k);
        if (list)
            list.push(op);
        else
            this.bySymbolAndType.set(k, [op]);

        if (op.operator === this.assignmentOperator && op.type === "infix")
            this.assignmentOperatorDecl = op;

        if (!op.parsingModes?.length)
        {
            throw new Error('Your operator does not specify any parsing mode and thus will not be used.')
        }

        for (const mode of op.parsingModes)
        {
            let list = this.byMode.get(mode);
            if (!list)
                this.byMode.set(mode, list = []);

            const tokenValue = op.type === 'ternary' || op.type === 'delimited' ? op.operator.substring(0, op.operator.indexOf(',')) : op.operator;
            const wantedFollow = op.follow ? op.follow.source : '';
            let matching = list.find(x => x.token.value === tokenValue && (x.follow ? x.follow.source : '') === wantedFollow);

            if (!matching)
                list.push(matching = {
                    token: new Token(op.type === 'ternary' || op.type === 'delimited' ? op.operator.substring(0, op.operator.indexOf(',')) : op.operator),
                    follow: op.follow,
                    operators: [op]
                });
            else
                matching.operators.push(op);

            list.sort((a, b) => b.token.value.length - a.token.value.length);

            const operatorFlags = op as unknown as { commutative?: boolean; assignable?: boolean };
            if (op.type === 'infix' && operatorFlags.commutative === true)
            {
                if (op.parameters.length != 2)
                    throw new Error('infix commutative operators may only have 2 parameters');
                if (op.parameters[0]!.type !== op.parameters[1]!.type)
                {
                    const commutated = {
                        ...op,
                        parameters: [op.parameters[1]!, op.parameters[0]!]
                    };
                    matching.operators.push(commutated);

                    if (op.returnType.kind === 'conditional')
                        commutated.returnType = {
                            ...op.returnType, trueType: op.returnType.falseType, falseType: op.returnType.trueType
                        }

                    const narrow = (op as { narrow?: NarrowHook }).narrow;
                    if (narrow)
                        commutated.narrow = (rightType, leftType, rightKey, leftKey) => leftType ? narrow(leftType, rightType, leftKey, rightKey) : undefined;
                }
            }
        }

        if ((op as unknown as { assignable?: boolean }).assignable === true && op.type === 'infix')
        {
            if (!this.assignmentOperatorDecl)
                throw new Error(
                    `Cannot derive compound assignment for '${op.operator}' — the assignment `
                    + `operator ('${this.assignmentOperator}') must be registered before `
                    + `any operator marked assignable: true.`
                );

            const compoundSymbol = op.operator + this.assignmentOperator;

            // Safety net against e.g. '<' marked assignable colliding with
            // the real, distinct '<=' operator.
            // if (this.get(compoundSymbol, "infix").length > 0)
            //     throw new Error(
            //         `Cannot derive compound assignment '${compoundSymbol}' for '${op.operator}' — `
            //         + `'${compoundSymbol}' is already a distinct registered operator.`
            //     );

            // an operator that may not need `b` only assigns when it does: `a op (a = b)`, not `a = a op b`
            if ((op as unknown as { shortCircuit?: string }).shortCircuit)
                this.registerAssigningCompound(op as InfixOperator<Kind, ExpressionLite>, compoundSymbol);
            else
                this.registerAssignedCompound(op, compoundSymbol);
        }
    }

    /** `a op= b` is `a = a op b`, one for each overload of the operator */
    private registerAssignedCompound(op: Operator<Kind>, compoundSymbol: string): void
    {
        this.register({
            ...op,
            ...this.compoundSyntax(),
            operator: compoundSymbol,
            replace(context: TypeInferenceContext<Type<Kind>>, left: ExpressionLite, right: ExpressionLite)
            {
                const replaceHook = (op as { replace?: ReplaceHook }).replace;
                const value = replaceHook
                    ? replaceHook(context, left, right) as ExpressionLite
                    : { type: ExpressionType.BinaryExpression, left, right, operator: op.operator } as unknown as ExpressionLite;
                const assignment = { type: ExpressionType.AssignmentExpression, left, right: value } as unknown as ExpressionLite;
                // what the operator typed itself is also what the assignment gives
                const typed = replaceHook && context.getType(value);
                if (typed)
                    context.setType(assignment as never, typed);
                // what the assignment assigns is `a op b`, an expression no walker has seen yet
                if (!replaceHook)
                    (assignment as { computes?: boolean }).computes = true;
                return heldReference(left, assignment);
            }
        } as unknown as Operator<Kind>);
    }

    /**
     * `a op= b` is `a op (a = b)`: the operands keep their values (no parameter types that would cast them to those of
     * the operator) and `b` is only evaluated when it is assigned. Declared once for all the overloads of the operator.
     * An operator that rewrites itself (`??`) rewrites `a op (a = b)` with its own `replace`.
     */
    private registerAssigningCompound(op: InfixOperator<Kind, ExpressionLite>, compoundSymbol: string): void
    {
        if (this.get(compoundSymbol, 'infix').length)
            return;
        const unknown = { kind: 'primitive', name: 'unknown' } as Type<any>;
        const assignmentSymbol = this.assignmentOperator;
        this.register({
            ...op,
            ...this.compoundSyntax(),
            operator: compoundSymbol,
            shortCircuit: undefined,
            narrow: undefined,
            parameters: [{ name: 'left', rest: false, optional: false, type: unknown }, { name: 'right', rest: false, optional: false, type: unknown }],
            returnType: unknown,
            replace(context: TypeInferenceContext<Type<Kind>>, left: ExpressionLite, right: ExpressionLite)
            {
                const loc = (right as unknown as Located).loc;
                const assignment = { type: ExpressionType.BinaryExpression, operator: assignmentSymbol, left, right, loc } as unknown as ExpressionLite;
                const replaceHook = (op as { replace?: ReplaceHook }).replace;
                // (what the assignment gives is what is assigned: the operator types its result from its operands)
                const value = context.getType(right);
                if (replaceHook && value)
                    context.setType(assignment as never, value);
                const body = replaceHook
                    ? replaceHook(context, left, assignment) as ExpressionLite
                    : { type: ExpressionType.BinaryExpression, operator: op.operator, left, right: assignment, loc: { start: (left as unknown as Located).loc?.start, end: loc?.end } } as unknown as ExpressionLite;
                // (the operator may give the assignment alone: a `left` that never holds a value)
                if (body !== assignment)
                    (body as { assigns?: boolean }).assigns = true;
                return heldReference(left, body);
            }
        } as unknown as Operator<Kind>);
    }

    /** the syntax of the assignment operator; never commutative, the left operand being also what is assigned */
    private compoundSyntax(): Partial<InfixOperator<Kind, ExpressionLite>>
    {
        const assignment = this.assignmentOperatorDecl as InfixOperator<Kind, ExpressionLite>;
        return {
            precedence: assignment.precedence,
            associativity: assignment.associativity,
            parsingModes: assignment.parsingModes,
            commutative: false,
            assignable: false,
        };
    }

    registerAll(ops: Operator<Kind>[]): void
    {
        for (const op of ops) this.register(op);
    }

    /** Every overload for one (symbol, type) pair — the candidate list to
     *  hand to findOverload once operand types are known. */
    get(symbol: string, type: Operator<Kind>["type"]): Operator<Kind>[]
    {
        return this.bySymbolAndType.get(this.key(symbol, type)) ?? [];
    }

    can_parse<TOperator extends Operator<Kind> = Operator<Kind>>(source: StringCursor, mode: string): MatchingOperator<Kind, TOperator>[]
    {
        const entries = this.byMode.get(mode);
        const matched: RegistryEntry[] = [];
        if (entries)
            for (const entry of entries)
                if (entry.token.can_parse(source, entry.follow))
                    matched.push(entry);
        return matched as unknown as MatchingOperator<Kind, TOperator>[];
    }

    /** Every overload for a symbol across ALL types (prefix + infix + …) —
     *  useful when the parser hasn't yet decided which one it's looking at
     *  (e.g. deciding whether `-` at this cursor position is unary or
     *  binary is itself a parsing decision, not a registry one). */
    getAllForSymbol(symbol: string): Operator<Kind>[]
    {
        const known = this.bySymbolCache.get(symbol);
        if (known)
            return known.slice();
        const result: Operator<Kind>[] = [];
        // (built once: a template inside the loop would build one text per entry of the map)
        const suffix = `:${symbol}`;
        for (const [k, list] of this.bySymbolAndType)
            if (k.endsWith(suffix))
                for (let i = 0; i < list.length; i++)
                    result.push(list[i]!);
        this.bySymbolCache.set(symbol, result);
        return result.slice();
    }

    /** True if ANY overload of (symbol, type) applies in the given parsing
     *  mode — for gating whether a generic parser plugin should even
     *  attempt to match here (mirrors the `context.currentMode ===
     *  'expressions'`-style checks your PrefixPlugin already does). */
    appliesInMode(symbol: string, type: Operator<Kind>["type"], mode: string): boolean
    {
        return this.get(symbol, type).some(op => op.parsingModes.includes(mode));
    }

    /**
     * Parse-time metadata for a symbol+type. precedence/associativity are
     * properties of the SYNTAX, not of any individual overload — every
     * overload of e.g. infix `+` needs the same precedence, or `a + b + c`
     * would parse differently depending on which overload eventually
     * matches, which makes no sense (parsing happens before type
     * inference). Rather than silently picking the first overload's values,
     * this checks every overload agrees and throws if they don't — that's
     * a real authoring bug (two `+` declarations with different
     * precedence), worth catching at registration time rather than
     * producing inconsistent parse trees depending on which overload a
     * given call happens to resolve to.
     */
    parseInfo(symbol: string, type: Operator<Kind>["type"]): { precedence: number; associativity?: string; parsingModes: string[] } | undefined
    {
        const ops = this.get(symbol, type);
        if (!ops.length) return undefined;

        const [first, ...rest] = ops;
        for (const op of rest)
        {
            if (op.precedence !== first!.precedence)
                throw new Error(`Operator '${symbol}' (${type}): conflicting precedence across overloads (${first!.precedence} vs ${op.precedence})`);
            if ((op as any).associativity !== (first as any).associativity)
                throw new Error(`Operator '${symbol}' (${type}): conflicting associativity across overloads`);
        }

        return {
            precedence: first!.precedence,
            associativity: (first as any).associativity,
            parsingModes: first!.parsingModes,
        };
    }

    public initializeParser(parser: Parser<Kind>)
    {
        for (const op of this.bySymbolAndType.values())
        {
            const declaration = op[0]!;
            const token = declaration.type === 'ternary' || declaration.type === 'delimited'
                ? declaration.operator.substring(0, declaration.operator.indexOf(','))
                : declaration.operator;
            // a word that is only an operator in type positions (`keyof`, `infer`) is still a valid name in code
            const typeOnlyWord = /^[A-Za-z]+$/.test(token) && !declaration.parsingModes.some(mode => mode === 'expressions' || mode === 'statements');
            if (typeOnlyWord)
                parser.nonReservedKeywords.add(token);
            else
                parser.reservedKeywords.add(token);
        }
    }
}