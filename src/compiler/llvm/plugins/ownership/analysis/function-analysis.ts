/** Builds the analysis of one `owned` function from its parts, and runs it. */
import type { Node, Report } from '../ast.js';
import type { ClassInfo, Method } from '../class-info.js';
import type { Declarations } from '../declarations.js';
import { ArgumentPassing } from './argument-passing.js';
import { Arguments } from './arguments.js';
import { Assignments } from './assignments.js';
import { CallEvaluation } from './call-evaluation.js';
import { CallbackCheck } from './callback-check.js';
import { CallbackSignatures } from './callback-signatures.js';
import { Calls } from './calls.js';
import { Choices } from './choices.js';
import { Clones } from './clones.js';
import { CurrentState } from './current-state.js';
import { Diagnostics } from './diagnostics.js';
import { ElementLoops } from './element-loops.js';
import type { Evaluation, Origin, Reference, Sink } from './evaluation.js';
import { Expressions } from './expressions.js';
import { FieldValues } from './field-values.js';
import { Flow } from './flow.js';
import { KeptOutside } from './kept-outside.js';
import { Lending } from './lending.js';
import { Locals } from './locals.js';
import { Looks } from './looks.js';
import { Marks } from './marks.js';
import { Members } from './members.js';
import { NewValues } from './new-values.js';
import { Parameters } from './parameters.js';
import { Places } from './places.js';
import { ReferenceBindings } from './reference-bindings.js';
import { References } from './references.js';
import { Returns } from './returns.js';
import { Statements } from './statements.js';
import { UnknownReceiver } from './unknown-receiver.js';
import { Uses } from './uses.js';
import { ValueBindings } from './value-bindings.js';
import { Values } from './values.js';
import { Writes } from './writes.js';

/** follows the objects through the body: reports what is wrong, and marks what to release */
class FunctionAnalysis implements Evaluation
{
    private readonly locals: Locals;
    private readonly marks: Marks;
    private readonly uses: Uses;
    private readonly values: Values;
    private readonly looks: Looks;
    private readonly expressions: Expressions;
    private readonly references: References;
    private readonly calls: Calls;
    private readonly parameters: Parameters;
    private readonly returns: Returns;
    private readonly statements: Statements;

    /** `method`: set when `fn` is one whose calls are followed. `constructedClass`: the class whose constructor `fn` is */
    constructor(private readonly fn: Node, declarations: Declarations, method: Method | undefined, constructedClass: ClassInfo | undefined, report: Report)
    {
        const { classes, functions } = declarations;
        const current = new CurrentState();
        const marks = new Marks();
        const diagnostics = new Diagnostics(classes, report);
        const locals = new Locals(fn, classes, current);
        const flow = new Flow(current, locals);
        const callbacks = new CallbackSignatures(classes, functions);
        const places = new Places(classes, functions, locals, callbacks);
        const uses = new Uses(locals, current, diagnostics, marks);
        const lending = new Lending(places, locals, current, uses, diagnostics, this);
        this.references = new References(places, current, flow, lending, this);
        const passing = new ArgumentPassing(declarations, locals, uses, diagnostics, this);
        const args = new Arguments(lending, locals, current, diagnostics, passing);
        const callbackCheck = new CallbackCheck(declarations, callbacks, locals, uses, diagnostics,
            callback => new FunctionAnalysis(callback, declarations, undefined, undefined, report).run());
        const keptOutside = new KeptOutside(declarations, places, locals, diagnostics);
        const unknownReceiver = new UnknownReceiver(locals, current, uses, diagnostics, this);
        const callEvaluation = new CallEvaluation(classes, uses, diagnostics, callbackCheck, args);
        this.calls = new Calls(classes, places, unknownReceiver, keptOutside, callEvaluation, this);
        const clones = new Clones(classes, lending, marks, diagnostics);
        const choices = new Choices(classes, locals, flow, this);
        const newValues = new NewValues(declarations, places, uses, diagnostics, clones, args, this);
        this.values = new Values(places, locals, uses, diagnostics, newValues, choices, this);
        const looks = new Looks(places, locals, uses, diagnostics, this);
        const members = new Members(classes, places, locals, uses, diagnostics, looks, this);
        const referenceBindings = new ReferenceBindings(places, locals, current, uses, diagnostics, this);
        const valueBindings = new ValueBindings(classes, locals, current, uses, diagnostics, this);
        const fieldValues = new FieldValues(constructedClass, classes, places, diagnostics, marks, this);
        const writes = new Writes(places, locals, current, uses, diagnostics, this);
        const assignments = new Assignments(locals, referenceBindings, valueBindings, fieldValues, writes);
        this.expressions = new Expressions(locals, uses, diagnostics, newValues, choices, members, assignments, this);
        const elementLoops = new ElementLoops(places, lending, locals, current, flow, diagnostics);
        const returns = new Returns(fn, classes, places, locals, uses, diagnostics, this);
        this.statements = new Statements(locals, uses, flow, diagnostics, assignments, elementLoops, returns, this);
        this.parameters = new Parameters(fn, method, constructedClass, classes, locals, current, diagnostics);
        this.locals = locals;
        this.marks = marks;
        this.uses = uses;
        this.looks = looks;
        this.returns = returns;
    }

    value(node: Node | undefined, intoLocal: boolean = false, sink?: Sink): Origin
    {
        return this.values.value(node, intoLocal, sink);
    }

    read(node: Node | undefined): void
    {
        this.looks.read(node);
    }

    evaluate(node: Node | undefined): void
    {
        this.expressions.evaluate(node);
    }

    borrowOf(node: Node): Reference | undefined
    {
        return this.references.borrowOf(node);
    }

    call(node: Node): Reference | undefined
    {
        return this.calls.call(node);
    }

    /** a dry run: nothing is written on the AST */
    changesThis(): boolean
    {
        this.analyse();
        return this.uses.changesThis;
    }

    run(): void
    {
        this.analyse();
        this.marks.write(this.locals);
    }

    private analyse(): void
    {
        this.returns.readSources();
        this.parameters.declare();
        this.statements.follow(this.fn['body']);
    }
}

export function analysis(declarations: Declarations, fn: Node, report: Report): FunctionAnalysis
{
    const { classes, methods } = declarations;
    return new FunctionAnalysis(fn, declarations, methods.get(fn), [...classes.values()].find(info => info.constructorNode === fn), report);
}
