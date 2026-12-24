/** Follows the statements of a function, each along the paths it opens. */
import { declarationsOf } from '../../../../../parser/helpers/declaration-group.js';
import type { Node } from '../ast.js';
import type { Assignments } from './assignments.js';
import type { Diagnostics } from './diagnostics.js';
import type { ElementLoops } from './element-loops.js';
import type { Evaluation } from './evaluation.js';
import type { Flow } from './flow.js';
import type { Locals } from './locals.js';
import type { Returns } from './returns.js';
import type { Uses } from './uses.js';

export class Statements
{
    constructor(private readonly locals: Locals, private readonly uses: Uses, private readonly flow: Flow, private readonly diagnostics: Diagnostics,
        private readonly assignments: Assignments, private readonly elementLoops: ElementLoops, private readonly returns: Returns, private readonly evaluation: Evaluation) { }

    follow(statement: Node | undefined): void
    {
        if (!statement || !this.flow.reachable)
            return;
        switch (statement['statementKind'])
        {
            case 'block':
                return this.flow.block(statement, declared =>
                {
                    for (const child of statement['statements'] as Node[])
                    {
                        this.follow(child);
                        if (child['statementKind'] === 'variable-declaration' && this.locals.get(child['name']))
                            declared.push(child['name']);
                    }
                });
            case 'variable-declaration':
                return this.assignments.declare(statement);
            case 'expression':
                return this.expression(statement['expression']);
            case 'if':
                this.evaluation.read(statement['condition']);
                return this.flow.either(() => this.follow(statement['thenBranch']), () => this.follow(statement['elseBranch']));
            case 'while':
                return this.flow.loop(jumps =>
                {
                    this.evaluation.read(statement['condition']);
                    const exit = this.flow.here();
                    this.follow(statement['body']);
                    this.flow.resume(jumps.continues);
                    return exit;
                });
            case 'do-while':
                return this.flow.loop(jumps =>
                {
                    this.follow(statement['body']);
                    this.flow.resume(jumps.continues);
                    this.evaluation.read(statement['condition']);
                    return this.flow.here();
                });
            case 'for':
                return this.forLoop(statement);
            case 'switch': {
                this.evaluation.read(statement['expression']);
                const clauses: Node[][] = (statement['cases'] as Node[]).map(clause => clause['body']);
                if (statement['defaultCase'])
                    clauses.push(statement['defaultCase']);
                return this.flow.clauses(clauses, !!statement['defaultCase'], body =>
                {
                    for (const child of body)
                        this.follow(child);
                });
            }
            case 'break':
            case 'continue':
                if (statement['label'])
                    this.diagnostics.error(statement, `Labelled 'break' / 'continue' is not supported in owned code`);
                return this.flow.jump(statement['statementKind'] === 'break' ? 'breaks' : 'continues', statement);
            case 'return':
            case 'throw':
                this.returns.evaluate(statement);
                return this.flow.stop();
            case 'try':
                this.flow.attempt(() => this.follow(statement['body']), () => this.follow(statement['catchBody']));
                return this.follow(statement['finallyBody']);
            default:
                return this.evaluation.evaluate(statement);
        }
    }

    private expression(expression: Node): void
    {
        if (expression['type'] === 'unary' && expression['operator'] === 'drop')
        {
            const local = this.locals.of(expression['operand']);
            if (local)
            {
                this.uses.take(expression['operand'], local, 'drop', true);
                return;
            }
        }
        this.evaluation.read(expression);
    }

    private forLoop(statement: Node): void
    {
        const initializer = statement['initializer'];
        if (initializer?.statementKind)
            for (const declaration of declarationsOf(initializer as never))
                this.follow(declaration as never);
        else
            this.evaluation.read(initializer);
        if (statement['loopType'] === 'for-of' && this.elementLoops.follow(statement, () => this.follow(statement['body'])))
            return;
        this.evaluation.read(statement['object'] ?? statement['iterable']);
        this.flow.loop(jumps =>
        {
            this.evaluation.read(statement['condition']);
            const exit = this.flow.here();
            this.follow(statement['body']);
            this.flow.resume(jumps.continues);
            if (this.flow.reachable)
                this.evaluation.read(statement['increment']);
            return exit;
        });
    }
}
