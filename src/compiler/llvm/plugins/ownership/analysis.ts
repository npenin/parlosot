/**
 * Moves, copies and drops of the class-instance locals of `owned` functions: native structs, and plain (`JSObject`)
 * instances of `owned` classes.
 *
 * A bare use of an object where its value is taken (`let b = a`, `f(a)`, `return a`) moves it, like `move a`: using `a`
 * afterwards is an error, on every path where it may have been moved. Instances of a `copy` class are duplicated instead.
 *
 * `borrow readonly a` (shared) and `borrow a` (exclusive) make a reference, held by a `let` or passed to a `borrow`
 * parameter of an owned function. A reference stays usable until its owner is used in a conflicting way: moved, changed,
 * released at the end of its scope, or (for an exclusive one) merely read. The error is reported at the next use of the
 * reference, so a reference that is not used again restricts nothing. A reference never moves the value out.
 *
 * `borrow r` of a reference, or `borrow a.child`, borrows again: using the new reference leaves the one it came from
 * usable, using that one ends the new one.
 *
 * A method of an `owned` native class borrows `this`, exclusively when its body changes it (inferred). While the
 * arguments are evaluated, the receiver is only reserved, so they may still read it (`v.push(v.len())`).
 *
 * An `owned native class` with a `drop()` method, or a field holding an `owned native class` instance, is destructible,
 * and so are the classes of those fields. Their instances have exactly one owner: anything that could keep a second
 * pointer is an error. That is what lets them be destroyed (drop(), owned fields, free) with certainty, including as
 * parameters, results and fields.
 *
 * `clone a` makes a new instance: with the class's `clone()` when it has one, else bit for bit, cloning owned fields in
 * turn. A class with `drop()` needs its own `clone()`.
 *
 * For the other classes releasing stays conservative: a local is freed only when it holds an instance this
 * function created (`new`, a copy, or a move of another such local) and every other use reads or writes a scalar field
 * or compares it. Anything else may keep the pointer, so the value leaks. A wrong "no" costs memory; a wrong "yes" is a
 * use-after-free.
 *
 * The result is written on the AST for the backend:
 *  - `ownershipDrop` on a declaration or parameter: release it when its scope is left (the class name when destructible);
 *  - `ownershipClone` on a `clone` expression: how to make the new instance;
 *  - `ownershipDestroy` on a class: generate its destructor; `ownershipGlue` / `ownershipReleaseField` name one to call;
 *  - `ownershipUse` on an identifier: `move` (null the slot, so the release is a no-op: the drop flag), `copy` or `drop`;
 *  - `ownershipRelease` on an assignment: release the previous value of that local.
 *
 * This file is the entry point. Declarations are read by the files next to it, and the body of each function is followed
 * by those of `analysis/`: `agent-guide/llvm-backend.md` 9.8 has a map of them.
 */
import type { Node, Report } from './ast.js';
import { checkBorrowFields } from './borrow-fields.js';
import { checkBoundary } from './boundary.js';
import { checkCopyClass } from './copy-class.js';
import { readDeclarations, type Modules } from './declarations.js';
import { analysis } from './analysis/function-analysis.js';
import { isLend, lentType } from './lend.js';

export function analyseOwnership(program: unknown, report: Report, modules?: Modules): void
{
    const declarations = readDeclarations(program as Node, modules?.source ?? '', modules, new Map(), report);
    const { classes, classNodes, ownedFunctions, methods } = declarations;

    for (const node of classNodes)
        if (node['modifiers']?.isCopy)
            checkCopyClass(node, report);

    for (const node of classNodes)
        checkBorrowFields(node, classes, report);

    // nothing to check in a module that asks for none of it
    if (declarations.none)
        return;

    // `release()` of a `Lend` destroys what only it can own
    for (const node of classNodes)
        if (isLend(node['name']) && classes.get(lentType(node['name']))?.sole)
            node['ownershipLendRelease'] = lentType(node['name']);
    checkBoundary(program as Node, report, declarations.imported);

    for (const fn of new Set(ownedFunctions))
        if (fn['returnBorrow'] && (fn['isAsync'] || 'visibility' in fn && !methods.has(fn)))
            report(`A static, inherited, overloaded or async method or function cannot return a borrow yet ('${fn['name']}')`, fn['loc']);
        else if (fn['body'] && !fn['isAsync'])
            analysis(declarations, fn, report).run();
}
