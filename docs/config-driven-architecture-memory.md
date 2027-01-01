# Config-Driven Compiler Architecture Memory

## Purpose

This project is a **generic compiler/transpiler framework** where behavior is controlled by configuration, not hard-coded backend assumptions.

The intended model is:
- Parse is mandatory and always first.
- Remaining phases are declared by config.
- Each phase is driven by a root walker/plugin that delegates node handling to other plugins.
- A single plugin may cover multiple phases and should be registerable in each phase.

---

## Target Architecture (Desired)

## 1) Config is the source of truth

A config file should define:
- Extension modules to load.
- Enabled phases and their order (except parse, always first).
- Optional phase-specific options.
- Runtime target/toolchain options.

Conceptual shape:

```json
{
  "extensions": ["compiler/base", "compiler/typescript", "compiler/llvm"],
  "phases": [
    "type-inference",
    "ownership",
    "emit",
  ],
  "compiler": {
    "target": "llvm-ir",
    "debug": true
  }
}
```

## 2) Phase pipeline contract

- **parse**: mandatory phase, always first, source -> AST.
- Other phases execute in configured order.
- A phase runner receives the current artifact, context, and plugin registry.
- Output of phase N becomes input to phase N+1.

## 3) Root walker per phase

Each phase has one orchestrator/root walker:
- Processes only the root node.
- Delegates sub-node processing to registered handlers/plugins.
- Provides consistent error aggregation and diagnostics.

## 4) Multi-phase plugins

A plugin can implement one or many phase handlers (e.g. parse + semantic + emit).
Registration should be phase-aware and explicit:
- Either explicit phase list in plugin metadata.
- Or phase capability methods discovered at load time.

## 5) Backend specialization is still valid

The model is now split into:
- a **new base pipeline architecture** (`src/pipeline/*`) that establishes generic phase execution,
- and the **legacy compiler orchestration** (`src/compiler/compiler.ts`, `src/cli.ts`) that still drives current production behavior.

---

## Baseline Now In Place (Implemented)

## 1) Generic pipeline runner exists

- `src/pipeline/runner.ts` provides a standalone `PipelineRunner`.
- `parse` is mandatory and injected first.
- Remaining phases come from runtime config (`PipelineConfig.phases`).
- The runner enforces strict dispatch semantics per phase:
  - `0` matching plugins => error,
  - `>1` matching plugins => conflict error,
  - exactly `1` => plugin invoked.

## 2) Plugin contract is phase-aware and generic

- `src/pipeline/types.ts` defines `PhaseWalkerPlugin`.
- Plugin contract uses `canHandle(...)` + `handle(...)`.
- `handle(...)` returns `PipelineRunResult<TOutput>`.
- The context carries `currentPhase`, diagnostics, and execution state.

## 3) Phase method delegation is standardized

- `PhaseWalkerBase` delegates from generic `canHandle/handle` into phase-specific methods:
  - `can_parse` / `parse`
  - `can_semantic` / `semantic`
  - `can_emit` / `emit`
- This preserves the key behavior: plugins own phase specialization while runner keeps generic dispatch.

## 4) Baseline phase set is explicit

- Current `PhaseName` is intentionally narrow: `'parse' | 'semantic' | 'emit'`.
- This is a deliberate base architecture foundation before reopening fully dynamic/custom phases.

## 5) Context + diagnostics baseline is established

- `DefaultPipelineContext` in `src/pipeline/context.ts` implements diagnostics and phase state.
- `reportError(...)` returns a failure `PipelineRunResult` for pipeline propagation.

---

## Current Architecture Snapshot (Project-wide)

## New generic baseline (active in `src/pipeline/*`)

- Runner is plugin-driven (no root-walker registry in current baseline).
- Plugin output contract is normalized to `PipelineRunResult`.
- Parse-first invariant is enforced by runner.

## Legacy production path (still active outside pipeline baseline)

- `Compiler.compile()` still orchestrates parse -> semantic analyzers -> generator.
- LLVM pass 2 remains handled separately by serializer/helper path.
- CLI still follows preset/config loading in existing compiler flow.

This means the new base architecture is in place, while full migration of the production flow is still pending.

---

## What Changed vs Previous Memory

- Previous doc described pipeline runner and root-walker target design as future work.
- That is now outdated: a standalone runner is implemented and should be treated as the baseline architecture for next steps.
- The memory now tracks migration from this baseline instead of from scratch.

---

## Remaining Gaps From This New Baseline

## 1) ExtensionLoader is not yet the single source of phase registration

- `ExtensionLoader` still classifies plugins by fixed buckets (`parser`, `semantic`, `walker`, `emit`, `codegen`).
- It does not yet expose a canonical phase-registration map for the pipeline runner.

## 2) Baseline phase names are closed

- `PhaseName` is fixed to `parse|semantic|emit`.
- Full custom phase names from config/extensions are not yet enabled.

## 3) Legacy compiler/CLI path is not yet driven by PipelineRunner

- The main compile path still uses legacy orchestration.
- Pipeline baseline exists but is not yet wired as the default execution engine.

## 4) LLVM multi-step flow is not yet expressed as baseline phases

- The baseline currently models `emit` as one phase.
- Explicit baseline phases for LLVM IR build + serialization are still pending.

## 5) Config schema still lacks first-class pipeline section for production flow

- Existing config behavior remains extension-centric in production path.
- Full runtime phase plan usage is still incomplete outside `src/pipeline/*`.

---

## Next Migration Steps (from current baseline)

1. Make `ExtensionLoader` own phase registration explicitly (phase -> plugins).
2. Feed `PipelineRunner` directly from loader phase registrations.
3. Expand phase model from fixed union to configurable/custom phase names.
4. Represent LLVM as explicit multi-step phases in the same runner.
5. Route CLI/compiler main flow through `PipelineRunner`.
6. Keep compatibility shims for existing plugin implementations during transition.

---

## Practical Invariants To Preserve

- Parse remains mandatory and first.
- Single-match plugin dispatch remains strict and deterministic.
- `canHandle`/`handle` remains generic entrypoint; phase methods remain plugin-owned specialization.
- Diagnostics remain aggregated across phases.
- Existing extensions continue to function during migration.

---

## High-Signal Files (current baseline)

- `src/pipeline/types.ts`: core contracts, phase/plugin/result/context model.
- `src/pipeline/runner.ts`: parse-first execution and conflict rules.
- `src/pipeline/context.ts`: default diagnostics/execution context.
- `src/shared/extensions/extension-loader.ts`: current plugin bucket registration (legacy integration point).
- `src/compiler/compiler.ts`: current production orchestration path.
- `src/cli.ts`: runtime config/preset behavior and toolchain invocation.

This document is now the durable memory for the **implemented base architecture** and the remaining migration path.