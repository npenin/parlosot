# Design note: value representation and memory management

> Open tasks are tracked in `ROADMAP.md` (section 3); this file keeps the details.

Status: **proposal, nothing here is decided** unless it says "done". Written 2026-11-27 on `claude/conformance-suite`.
Goal it serves: a full ECMAScript runtime (`SELF_HOST_PLAN.md`, "ECMAScript runtime").

## 1. The rule

**The stored form of a value must not depend on the static type of whoever reads it.**

TypeScript types are erased and can be wrong (`any`, `as`). A property written through a typed reference and read through
`any` crashed for that reason. Boxing only the literals that flow into `any` was tried and reverted: casting back then crashed.

Corollary: a typed fast path is fine only where nothing else can reach the same storage (locals, registers, `native` classes).

## 2. Where we are

| Storage | Representation today |
|---|---|
| `any` / `unknown` value | NaN-boxed (done, layout in `value.tsn`) |
| `JSObject` property slot | NaN-boxed (done) |
| Array elements (`ECMAScriptArray`) | raw slot |
| `Map` / `Set` entries | raw slot |
| Generic `T` (native classes) | raw slot |
| Generic `T` (plain classes) | boxed |
| Closure arguments / return | raw slot by static type; return kind kept in closure flags |
| Closure captures | raw, in a `calloc`'d environment |
| `native` class fields, `ptr`, `Uint8Array` | raw (by design) |

Memory: allocation is `calloc` / `malloc` / `realloc`, and the runtime frees nothing. Allocation sites are spread over about
ten emitters plus a few runtime modules. Each entry into a `try` allocates a 512-byte jump buffer.

## 3. Values

### 3.1 Encoding (done)

Offset NaN-boxing. All-zero bits are `undefined`; top 16 bits 1..14 are a tag with a 48-bit payload; 15 and above are numbers.

### 3.2 Gaps to close in the encoding

- **`null` (done for boxed values):** tag 9. `any`, `unknown` and object properties keep it apart from `undefined`; `===`, `==`,
  `??`, `typeof` and truthiness follow. Typing is unchanged (`null` is typed as `undefined`), so **typed storage still merges
  them**: a `string | null` variable viewed as `any` reads `undefined` (known case in `conformance/cases.ts`). Fixing that
  needs a `null` type through inference and lowering.
- **Symbol and BigInt** need a tag each. Tags 10 to 14 are free.
- **`i64` / `u64`** do not fit in a double. Keep them out of boxed storage, or box them as BigInt. Today they would lose precision.
- **Bare pointer rule.** An untagged non-zero word reads as an object, only because dynamic calls pass raw arguments. Remove it
  once closures are uniform, and make it an assertion.

### 3.3 Remaining raw storage

| Item | Proposal | Note |
|---|---|---|
| Arrays | every element boxed | `indexOf` / `includes` / `sort` must compare values, not slot bits (`NaN`, `-0`, string content) |
| `Map` / `Set` | keys and values boxed | the per-collection `kind` field can probably go |
| Generics | `T` is a box everywhere, except monomorphized `native` instantiations | monomorphization is on the `ownership` branch |
| Closures | one uniform entry (boxed arguments, boxed result), plus the typed entry for statically known calls | removes `rawSlot`, return-kind flags and the bare pointer rule |

Alternative for arrays: an element kind in the array header (all numbers, all pointers, boxed), as V8 does. Faster for number
arrays, but every access branches and a write through `any` must convert the whole array. **Recommendation: box everything
first, add element kinds later if profiles ask for it.**

`ptr[]` and native layouts stay raw. They are not ECMAScript values.

### 3.4 Cost, measured

A property-heavy loop (about 120 million accesses): 1.40 s before boxing, 2.3 s with box / unbox as calls, about 1.42 s with
them inlined. So boxing is affordable **only if the conversions are inlined**.

How they get inlined is not settled:
- Link-time optimization under `-O` keeps `value.tsn` as the only copy of the layout. The program that looped forever with it
  forced on was a miscompiled defaulted parameter (fixed, `selfhost/default-parameter.test.ts`); the suite then passes under `-O`
  except two conformance cases that behave differently when optimized (default `sort()`, the 3-million-string loop).
  Unoptimized builds stay slow.
- Emitting the sequences from `value-emit.ts` is fast in every build but writes the layout twice.

Array and collection boxing has not been measured.

## 4. Memory

### 4.1 What the language needs

Shared, cyclic object graphs; closures that outlive their frame; weak references (`WeakMap`, `WeakRef`,
`FinalizationRegistry`). No annotation can be required of ordinary code.

### 4.2 Options

| Option | For | Against |
|---|---|---|
| **A. Conservative collector (bdwgc)** | small change: replace the allocator; no root maps; copes with `setjmp` exceptions | third-party dependency; some garbage retained by chance; non-moving; tagged pointers need work (4.3) |
| B. Own precise collector | exact; can be compacting; understands the tags natively | needs root maps or a shadow stack in every function, and layout descriptors for every object: a large project |
| C. Reference counting | prompt release | cycles need a second collector; a cost on every reference write; touches all emitters |
| D. Ownership only (`ownership` extension) | no runtime cost, deterministic | opt-in and annotated; its plan leaves closures and arrays never freed; cannot express arbitrary JS graphs |

**Recommendation: A (see the spike in 4.3), with D kept as an optional optimization for `native` classes.** Put every allocation behind one runtime
module first, so that moving to B later is a local change.

### 4.3 Tagged pointers and bdwgc (spike done: it works on arm64 macOS)

Our references carry a tag in the top 16 bits, which a conservative scan does not recognize by default. Building bdwgc with
`-DPOINTER_MASK=0x0000FFFFFFFFFFFFULL` recovers the address, since the payload is the untouched address.

bdwgc is the git submodule `vendor/bdwgc`, pinned to `v8.2.12` (`git submodule update --init` after cloning). The spike is
`spikes/gc-tagged-pointers.c` (its header has the build commands). Objects held **only** through a tagged word, after forced
collections, at `-O0` and `-O2`:

| Holder | With the mask | Without it (control) |
|---|---|---|
| heap slot, static global, stack (200 each) | all survive | all reclaimed |
| chain of 200 tagged links | all survive | all reclaimed |
| one value meant to sit in a register | survives | reclaimed |
| unreferenced objects (200) | all reclaimed | all reclaimed |

In the source (v8.2.12) `FIXUP_POINTER` is applied to heap words during marking (`mark.c`), and stack words are tried both
raw and masked (`gc_pmark.h`, `GC_PUSH_ONE_STACK`), so untagged pointers keep working.

Not covered: it is a build-time setting that the public header does not document, so an upgrade must rerun the spike; Linux
and x86_64; threads (built with `enable_threads=OFF`); registers saved by `setjmp` into a heap buffer (our exceptions); how
much garbage is retained by numbers that happen to look like addresses.

### 4.4 Rules if A is chosen

- Allocate string and `Uint8Array` bytes as pointer-free (`GC_malloc_atomic`).
- Memory owned by libc (`fopen`, ...) is not scanned: it must never hold the only reference to a managed object.
- `ownership` drops currently call `free`; they must call the collector's free, or the two allocators will corrupt each other.
- Module globals, `JSObject` hook closures and exception state must be reachable from roots the collector scans.
- Weak collections and finalizers map to the collector's disappearing links and finalizers (from general knowledge, not checked).
- `value.tsn` uses a global scratch cell. It is single threaded; workers would need it per thread.

## 5. Order of work

Each step ends with `pnpm test` green and conformance cases for the behaviour it adds.

| # | Step | Done when |
|---|---|---|
| 1 | Spike: bdwgc built with the mask, objects held only through tagged words (**done**, 4.3) | done on arm64 macOS |
| 2 | Decide inlining (3.4); the `-O` hang is fixed | benchmark recorded, suite green with the chosen build |
| 3 | `null` distinct from `undefined` (done for boxed values, 3.2) | conformance cases for equality, `typeof`, `??`, `?.` |
| 4 | One allocation module; switch it to the collector | the 3-million-string case passes without `-O`, memory stays bounded in a longer loop |
| 5 | Box array, `Map`, `Set` elements | `o.a[1]` through `any` passes |
| 6 | Uniform closure entry; boxed generics | bare pointer rule and `rawSlot` deleted |
| 7 | Symbol, BigInt tags | conformance cases |

Step 4 is **done** (2026-11-28): native libc programs use bdwgc (`src/shared/gc.ts`, `src/native/gc-shim.c`; `--no-gc` to opt
out). Every allocation is scanned (no `GC_malloc_atomic` for byte buffers yet), musl builds do not collect, and Linux and
x86_64 are not verified. The 3-million-string crash was indeed stack growth (`alloca` in a loop, fixed by `hoist-allocas.ts`).

The note written before this: Step 4 may not by itself fix the 3-million-string crash: it looks like stack growth in the loop, which is a code generation
bug. Not confirmed.

Merge point: `ownership` (8 commits) and this line of work have diverged, and both change allocation and the native build.
Merge before step 4. `self-host-llvm` has also moved since this branch started.

## 6. Decisions needed

1. Adopt bdwgc (submodule, built with the mask)? The spike passes.
2. `null` through the type system, so typed storage keeps it too?
3. Box all array elements, accepting slower number arrays until element kinds exist?
4. Inlining: link-time optimization (one copy, fast only with `-O`) or compiler-emitted (two copies, always fast)?
5. Does "full runtime" include `eval` / `new Function`? It changes what must be linked into a program (not covered here).
