/**
 * Ownership, part of the LLVM backend: a target with a garbage collector (JavaScript, MSIL) has no use for it.
 *
 * `owned` is a scope modifier, like `async`: it marks the enclosing declaration as an ownership scope.
 *
 *     owned function build(): i32 { ... }
 *     owned class Buffer { ... }
 *     class Foo { owned run(): void { } }
 *
 * Inside such a scope, `move`, `borrow`, `borrow readonly`, `clone` and `drop` are prefix operators:
 *
 *     let b = move a;
 *
 * A bare use of a class instance (native, or of an `owned` plain class) moves it, and using it afterwards is an error; instances of a `copy native class`
 * are duplicated instead. Borrows are checked, and locals that cannot be shared are freed at scope end (`drop a` frees
 * early). `clone` only evaluates to its operand for now. Code that is not `owned` is not checked.
 * See `analysis.ts`, `boundary.ts` and OWNERSHIP_PLAN.md.
 */

import type { ParserPlugin } from '../../../../shared/parser-plugin.js';
import type { Parser } from '../../../../parser/parser.js';
import type { CompilerExtension, LocatedASTNode } from '../../../../shared/extensions.js';
import { Token } from '../../../../parser/helpers/token.js';
import type { PipelineContext, PipelineRunResult } from '../../../../pipeline/types.js';
import type { CompilationOptions } from '../../../types.js';
import { DefaultPipelineContext } from '../../../../pipeline/context.js';
import { PrefixPlugin } from '../../../../parser/plugins/prefix-plugin.js';
import type { ParseContext } from '../../../../parser/parser.js';
import type { Operator } from '../../../semantic/plugins/type-inference/_types.js';
import { isInModifierScope } from '../../../../shared/modifier-scope.js';
import { operatorPluginOf } from '../../../../shared/operator-registry.js';
import { analyseOwnership } from './analysis.js';
import type { Modules } from './declarations.js';
import type { Node } from './ast.js';
import path from 'node:path';
import { resolveImportPath } from '../../../semantic/plugins/resolve-import/root.js';
import { exportOrigin } from '../../../semantic/plugins/resolve-import/export-origin.js';
import { isRuntimeSource } from '../../../../shared/source-root.js';

export const OWNED_MODIFIER = 'Owned';
export const COPY_MODIFIER = 'Copy';

/** The scopes (`parser.modifiersByScope` keys) that accept `owned`. */
export const OWNED_SCOPES = ['function', 'class', 'class-method'] as const;

/**
 * Registers the `owned` modifier on the parser. It never matches anything itself: the declaration plugins
 * (function, class, method) read the modifier through `parser.modifiersByScope`.
 */
export class OwnedModifierPlugin implements ParserPlugin<LocatedASTNode, any>
{
    initializeParser(parser: Parser<any>): void
    {
        // (one scope per call: the self-compiled compiler has no call spread)
        for (const scope of OWNED_SCOPES)
            parser.registerScopedModifier({ modifier: OWNED_MODIFIER, token: new Token('owned') }, scope);
        parser.registerScopedModifier({ modifier: COPY_MODIFIER, token: new Token('copy') }, 'class');
        parser.nonReservedKeywords.add('copy');
        // `owned` stays a valid identifier everywhere else
        parser.nonReservedKeywords.add('owned');
    }

    can_parse(): boolean
    {
        return false;
    }

    parse(): never
    {
        throw new Error('OwnedModifierPlugin only registers a modifier; it never parses');
    }
}

/** Parsing mode of the ownership operators: not a real mode, so they are invisible outside `owned` scopes. */
export const OWNED_EXPRESSIONS_MODE = 'owned-expressions';

// an operand must follow on the same word boundary: `drop(x)`, `move = 1` and `clone as T` keep the identifier
const operand = '(?=\\s+(?!(?:as|in|instanceof|satisfies|is)\\b)[A-Za-z_$])';

function ownershipOperator(symbol: string, follow: string): Operator<any>
{
    return {
        operator: symbol,
        follow: new RegExp(follow),
        type: 'prefix',
        associativity: 'right',
        precedence: 90,
        parsingModes: [OWNED_EXPRESSIONS_MODE],
        tokenType: 'keyword',
        kind: 'function',
        typeParams: [{ kind: 'typeParam', name: 'T' }],
        parameters: [{ name: 'value', type: { kind: 'typeRef', name: 'T' } }],
        returnType: { kind: 'typeRef', name: 'T' },
        // no ownership semantics yet: the value is the operand's
        emit: (_context: unknown, value: unknown) => value,
    } as unknown as Operator<any>;
}

export const ownershipOperators: Operator<any>[] = [
    ownershipOperator('move', operand),
    // `borrow readonly` is one symbol (a single space); plain `borrow` must not swallow its first word
    ownershipOperator('borrow readonly', operand),
    ownershipOperator('borrow', '(?!\\s+readonly\\b)' + operand),
    ownershipOperator('clone', operand),
    ownershipOperator('drop', operand),
];

/** Parses the ownership operators, inside `owned` scopes only. Walking `UnaryExpression` stays with `PrefixPlugin`. */
export class OwnedOperatorPlugin extends PrefixPlugin<any, any>
{
    /** wins over `IdentifierPlugin` (-1): inside an owned scope these words are operators */
    readonly precedence = 0;

    protected override operatorMode(context: ParseContext, parser: Parser<any>): string | undefined
    {
        return context.currentMode === 'expressions' && isInModifierScope(parser, OWNED_MODIFIER) ? OWNED_EXPRESSIONS_MODE : undefined;
    }

    override can_walk(_node: any): _node is any
    {
        return false;
    }
}

type OwnershipContext = PipelineContext<'ownership'> & { options: CompilationOptions<any> };

/**
 * Root of the `ownership` phase (rule 7: one root per phase): moves, copies and drops (`ownership-analysis.ts`).
 */
export class OwnershipPhaseRoot
{
    readonly phaseRoot = 'ownership';

    /** the other modules are reached through the options */
    createContext(context: PipelineContext<any>, _loader: unknown, options: CompilationOptions<any>): OwnershipContext
    {
        return Object.assign(new DefaultPipelineContext('ownership', context.executedPhases), { options });
    }

    can_ownership(node: unknown, context: PipelineContext<'ownership'>): boolean
    {
        return context.currentPhase === 'ownership' && !!node && typeof node === 'object' && 'statementKind' in node && node.statementKind === 'program';
    }

    ownership(node: LocatedASTNode, context: OwnershipContext): PipelineRunResult<LocatedASTNode>
    {
        const { source, compiledModules } = context.options;
        const statements = (modulePath: string): unknown[] | undefined => compiledModules?.get(modulePath)?.output?.program.statements;
        const modules: Modules | undefined = source ? {
            source,
            // (the runtime is not owned code but for `Lend` and `OwnedMap`, which are checked where they are used)
            program: modulePath => isRuntimeSource(modulePath) ? undefined : compiledModules?.get(modulePath)?.output?.program as unknown as Node | undefined,
            resolve: (from, importer) => resolveImportPath(from, path.dirname(importer)),
            origin: (modulePath, name) => exportOrigin(statements, modulePath, name),
        } : undefined;
        analyseOwnership(node, (message, loc) => context.reportRecoverableError(message, loc), modules);
        return context.pass(node);
    }
}

/** What `createLLVMExtension` registers; the `ownership` phase itself is placed in its `phases`. */
export const ownershipPlugins: CompilerExtension<any>[] = [
    new OwnedModifierPlugin(),
    operatorPluginOf(ownershipOperators),
    new OwnedOperatorPlugin(),
    new OwnershipPhaseRoot(),
];
