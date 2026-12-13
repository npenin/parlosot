# Facets: composing a class from units of behaviour and data

> Open tasks are tracked in `ROADMAP.md` (section 9); this file keeps the details.

Status: **design decided** (2026-12-06, revised 2026-12-09), not started. Branch: `shapes`. Written from a design discussion; nothing in the compiler changes yet.
Builds on DYNAMIC_CALL_PLAN.md (two worlds), JSVALUE_REFACTOR_PLAN.md (the JSValue says what a value is) and OWNERSHIP_PLAN.md.

The first idea was "traits" (an implementation outside the type, chosen by value kind). It became **facets** once the example below
was on the table: the need is composition of a host from parts that have their own data, not dispatch by kind.

## Purpose

A **facet** is like a class that a host is composed from. It has its own data, it may read data of the host, and it offers behaviour.
A host (a class) lists its facets. Example: a `Bird` is composed of `Flies` (depends on the bird's weight, owns a wing area) and
`LaysEggs` (owns the incubation time). A bat is a mammal that also has `Flies`; a platypus is a mammal that also has `LaysEggs`:
classification is no longer a tree.

What it solves that classes and interfaces do not:

- reuse of behaviour **and data** across unrelated classes, without a hierarchy;
- a facet states what it **requires** of its host, so it can be checked alone and reused;
- no hand written forwarding (`bird.flight.canFly(bird)`), no stored back pointer to the host;
- facets implementing one interface (`GivesBirth`) give one contract across species.

## Vocabulary

| Term | Meaning |
|---|---|
| facet | a unit of data and behaviour, composed into hosts |
| host | the class a facet is composed into |
| fixed facet | listed in the host's declaration (`can` or `embeds`) |
| `can` / `embeds` | `can`: the facet is an object of its own that the host refers to. `embeds`: the facet's data is part of the host's layout |
| dynamic class | a class flagged `dynamic`: its objects can be given more facets at run time |
| extension | a facet added to every instance of a class by another module, at compile time (`extend Bird can Swims;`) |
| attach | adding a facet to one object of a dynamic class, at run time |
| perspective | `host as Facet`: the facet itself, seen with this host as its `self` (see below) |

## Sketch (syntax is a placeholder)

```ts
interface GivesBirth { giveBirth(): Offspring; }

facet Flies requires { weight: number } {   // taken from the host
    protected wingArea: number;             // own data, per individual; the host may write it
    constructor(wingArea: number) { this.wingArea = wingArea; }   // no `self` here
    canFly(): boolean { return self.weight / this.wingArea < 25; }   // self: the host, this: the facet
}

facet LaysEggs implements GivesBirth {
    const incubationDays: number;     // own data, fixed per composition
    eggsLaid: number = 0;             // own data, per individual
    giveBirth(): Offspring { this.eggsLaid++; return new Egg(this.incubationDays); }
}

dynamic class Bird embeds Flies can LaysEggs({ incubationDays: 21 }) {
    weight: number;
    constructor(weight: number) {
        this.weight = weight;
        Flies(weight / 10);           // builds the facet, as `super(...)` builds the base
    }
    clip() { this.wingArea = 0; }     // the host changes facet data
}

// a facet may require a facet or an interface
facet Migrates requires CanMove {}

facet Swims { strokes: number = 0; swim(): void { this.strokes++; } }

// compile time, any class: every Bird has it
extend Bird can Swims;

// run time, `dynamic` classes only: this object has it
bird.attach(new Migrates());
(bird as? Migrates);              // may be absent
```

## Decisions

| # | Decision |
|---|---|
| F1 | A facet's data is **per individual**, **fixed per composition**, or both: the facet declares which member is which. |
| F2 | The facets of a class are **fixed at compile time** (declaration plus extensions), unless the class is `dynamic`. What changes on any host is facet *data* (a clipped bird has `wingArea` 0). |
| F3 | Members are **merged** into the host when the name is unambiguous: `bird.canFly()` is sugar for `(bird as Flies).canFly()`, which reaches the facet itself. Otherwise the perspective must be written. |
| F4 | **Compile time and run time are separate mechanisms** (table below). An **extension** is a fixed facet declared elsewhere: part of the layout of any class, with or without per-individual data, and unrelated to `dynamic`. **Attach** adds a facet to one object, only of a `dynamic` class, and is stored in its facet table. Per-individual data of an extension needs **default values**, since existing `new Bird()` calls do not know about it. |
| F5 | Facets can **implement interfaces**. A host satisfies an interface through its facets. |
| F6 | A host has **at most one provider per interface**. A second one is a compile error; at run time `attach` throws. (Replacing was rejected: it destroys facet data and invalidates references to the old facet.) |
| F7 | **Attach only**, no detach. A successful `as?` stays true, so the compiler can narrow on it, and owned code never holds a facet that vanished. |
| F8 | Requirements are a **clause of the facet's header**, not members of its body: `facet Flies requires { weight: number } { ... }`. The clause names an object type, a facet or an interface; several are combined with `&`, as in an intersection type (`requires CanMove & { weight: number }`), and the host must satisfy all of them. (A `requires` line among the fields was rejected as confusing.) |
| F9 | A requirement is met only by what the compiler can see: the host's own members, its fixed facets, and extensions the module imports. **A facet attached at run time never satisfies `requires`.** Attaching `Migrates` to a `Bird` is rejected at compile time unless `Bird` statically provides what `Migrates` requires. |
| F10 | **Extensions are scoped by import**: importing **the module that wrote `extend`** makes the extension visible (importing the facet alone does not). This is visibility, not layout. If any module of the program extends `Bird`, every `Bird` carries the data; a module that does not import the extending module does not see the members merged into `Bird`, and reaches them only through a perspective, if it imports `Swims`. Facets that are attached at run time are never merged, only reached through a perspective (`bird as? Swims`, which may be absent). |
| F11 | **Coherence is checked for the whole program.** An extension providing an interface that the class already gets from a fixed facet or another extension is an error at build time. The compiler therefore **collects every extension of the program before it lays out any class**. No orphan rule yet. |
| F12 | **A perspective reaches the facet**, with the host as `self`; it is not a copy and not a new value kind. It is a borrow: it cannot be stored in a field and cannot outlive the host. First class perspectives may come later. |
| F13 | **`facet`, `can`, `embeds`, `requires`, `extend` and `dynamic` are new keywords, in `.tsn` files only** (`self` has its meaning inside facets). The compiler's own `.ts` sources, which `tsc` must build and Node must run, do not use them. |
| F14 | **Operators on facets are left out of v1.** |
| F15 | **`value.tsn` is not part of this feature** (see "Related work"). |
| F16 | A host composes a facet with **`can`** (an object of its own, reached by reference) or **`embeds`** (part of the host's layout). `can` replaces `with`, to read like TypeScript's `implements` and `extends`. |
| F18 | **One facet object per host**: never shared. The host creates it, owns it and drops it. `can` and `embeds` differ in layout, not in ownership or behaviour. (Sharing was rejected: changing one host's facet data would change the others.) |
| F19 | **`extend` takes `can` or `embeds`**, as a class declaration does: `extend Bird can Swims;`, `extend Bird embeds Swims;`. |
| F20 | **`attach` takes only a constructor call** (`bird.attach(new Swims())`), never an existing facet object, so that nobody else holds the object and F18 holds without a run-time check. |
| F21 | **Arguments are split by what they describe.** Per-composition constants go in the class header as an object literal, known at compile time (`can LaysEggs({ incubationDays: 21 })`). Per-individual arguments go to the facet's `constructor`, which the host's constructor calls as **`Flies(...)`**. `new Bird(...)` only takes the host's own parameters. (`(this as Flies) = new Flies(...)` and `init Flies(...)` were rejected.) |
| F22 | **Order:** facets that need no arguments are built first, automatically, in declaration order (like field initializers); the host's constructor body then builds the others where it writes them. Drop is in reverse declaration order, whatever the construction order was. |
| F23 | **A facet's constructor cannot use `self`**: the host may be half built. The host passes in what the facet needs, so facets never depend on each other's construction order. |
| F24 | **The compiler checks the host's constructor:** a facet with required parameters is initialized exactly once on every path; its members are usable only after that and after the members it `requires` are assigned. |
| F25 | A facet added by `extend` must be buildable **without arguments** (header constants allowed). `attach` takes any arguments (`bird.attach(new Swims(5))`). `super(...)` builds the base class's facets. |
| F26 | **Facet members take TypeScript's modifiers:** public by default, `private` for the facet only, `protected` for the facet and its host (`protected wingArea` lets `bird.clip()` write it). |
| F17 | Inside a facet, **`self` is the host** (limited to what `requires` declares) and **`this` is the facet**. |

## Compile time and run time

| | Extension (compile time) | Attach (run time) |
|---|---|---|
| Written | `extend Bird can Swims;` or `extend Bird embeds Swims;` | `bird.attach(new Swims());` |
| Affects | every `Bird` | one object |
| Class must be `dynamic` | no | yes |
| Storage | like a fixed facet of the class | in the object's facet table |
| Members merged | yes, where the extension is imported | never |
| Access | `bird.swim()` | `(bird as? Swims)?.swim()` |
| Satisfies `requires` and interfaces statically | yes | no |
| Second provider of an interface | compile error | throws |

## Two worlds

**Native** (strong static types, no header):
- Embedded facets are part of the host's struct; a `can` facet is a separate object the host refers to. Calls are direct (static dispatch, monomorphized), with the host passed as `self`.
- A dynamic class has one extra hidden pointer: the facet table, looked up by facet id. Other classes keep a flat layout.
- A value typed as an **interface** (`GivesBirth[]` mixing species) is a host pointer plus a method table for that interface; a generic bound `<T extends GivesBirth>` is monomorphized and needs no table.
- Interfaces are structural today and `implements` is not checked (no use found in the compiler): a facet's `implements` needs a real check.

**ECMAScript** (every value is one 64-bit `JSValue`):
- A value cannot be a pair, so an interface call looks the method up through the host's shape, with the per-site inline cache of `PropertyShape`. That is where shapes pay off.
- Data of fixed facets and extensions would be flattened into the object's slots; the facet table holds attached facets.
- Crossing: a facet host held by `any` is a `JSNative` when it is a native class, as other native values are. Not designed further.

## Ownership

A host owns all its facets (F18), `can` and `embeds` alike: it drops them in reverse declaration order (F22), then itself. A perspective is a borrow of the host, so no facet outlives it; attach-only (F7) keeps owned code from holding a facet that disappears.

## Rejected or postponed

- Facets as the replacement of `if (tag === ...)` in `value.tsn`: numbers and strings are not composed of facets and their kinds are a closed set.
- Replacing a provider at run time (F6), detaching (F7).
- Dynamic facets satisfying `requires` (F9), merging dynamic facet members (F10).
- Perspectives as storable values (F12).
- Extensions without per-individual data only (no layout pass): rejected, `Swims` could not count its strokes.
- Importing the facet making an extension visible (F10): rejected, using `Swims` elsewhere must not change what `Bird` offers.
- Sharing a facet object between hosts (F18).
- Attaching an existing facet object (F20).
- An orphan rule, associated types, default methods in facet interfaces, operators: **not discussed yet**, to settle before the milestone that needs each.

## Milestones

Each ends with the full test suite, the native driver build (`tmp-selfhost-drv2/self.tsn` on `gt.tsn`) and a comparison of its IR.

1. **Fixed facets, native.** `facet`, `can`, `embeds`, `self`, `requires`, own and shared data, per-individual and per-composition members, facet construction (F21 to F24), `private` and `protected` (F26), merged names, perspectives. Proves the Bird example.
2. **Interfaces.** `implements` on facets with a real check, one provider per interface (F6), interface-typed values (pointer plus method table), generic bound `<T extends GivesBirth>`.
3. **Compile-time extensions.** `extend` with `can` or `embeds` (F19), the pass that collects every extension before any layout (check first how it fits the module-by-module pipeline), default values, visibility by import (F10), program-wide coherence (F11).
4. **Run-time attach.** The `dynamic` flag, the facet table, `attach` of a constructor call (F20), `as?` and its narrowing.
5. **ECMAScript.** Interface calls through shapes and inline caches; crossing between native hosts and `any`.

## Related work, not part of this plan

**Kind operators.** The `if (tag === ...)` chains of `value.tsn` (`truthy`, `typeOf`, `toString`, `strictEquals`, and the 26 tag tests of `any-members.tsn`) are a missing operator dispatch. `number` and `string` each declare their own conversion to `boolean`, as C# operators do; the compiler already finds conversions for static types (`findCastOperator`, `isImplicitlyConvertible`, `'<>'` operators). What is missing is the same lookup when the type is `any`: with a closed set of about 7 kinds, the compiler can generate the dispatch as a `switch` of direct calls (an indirect call per kind would block inlining on hot paths such as `truthy`). Per-kind configuration has precedent in `registerBoxTag`. This is step 7 of JSVALUE_REFACTOR_PLAN.md and deserves its own short plan.

## Pitfalls to remember (from this branch)

- Runtime class names are global: a facet or runtime class in the runtime must not take a name a program could use.
- A layout change that misses one emitter can break only the natively compiled compiler while all tests pass: always build `tmp-selfhost-drv2/self.tsn` and run it on `tmp-selfhost-drv2/gt.tsn`.
- Features go in plugins and operator declarations registered by an extension, not in the core (AGENTS.md rules 4, 5 and 13).
