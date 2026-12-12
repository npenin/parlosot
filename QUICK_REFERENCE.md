# Quick Reference: Multi-File Compilation

## The Problem
```typescript
// main.ts wants to use a function from math.ts
import { add } from './math';
const result = add(5, 3);
```

LLVM doesn't understand imports. How do we make it work?

## The Solution in 3 Steps

### 1. Emit a Declaration
When you see `import { add } from './math'`, emit:
```llvm
declare i32 @add(i32, i32)
```

### 2. Compile Each File
Separately compile:
- `math.ts` → `math.ll` (contains `define @add`)
- `main.ts` → `main.ll` (contains `declare @add` and calls to it)

### 3. Link the Files
```bash
llvm-link math.ll main.ll -o combined.ll
```

Done! External references are resolved.

---

## Code Snippets

### In Your ImportDeclarationPlugin

Already done! See [src/compiler/plugins/statements/import-declaration.ts](../src/compiler/plugins/statements/import-declaration.ts):

```typescript
emit(statement: ImportDeclaration, context: LLVMCodeGenContext): void {
    for (const spec of statement.imports) {
        const symbolName = spec.alias || spec.name;
        context.declareExternalSymbol(symbolName, statement.from);
    }
}
```

### In Your CodeGenContext

Already implemented! See [src/compiler/codegen/llvm-context.ts](../src/compiler/codegen/llvm-context.ts):

```typescript
declareExternalSymbol(name: string, sourceModule: string): void {
    // Emit the LLVM declaration
    this.module.declareExternal(name, 'i32', [], sourceModule);
    
    // Register in symbol table
    this.declareVariable(name, {
        name,
        type: { /* function type */ },
        isExternal: true
    });
}
```

### In Your IRModule

Already added! See [src/llvm-adapter/ir.ts](../src/llvm-adapter/ir.ts):

```typescript
class IRModule {
    externalDeclarations: ExternalDeclaration[] = [];
    
    declareExternal(name: string, returnType: LLVMType, 
                    parameters: LLVMType[], sourceModule?: string) {
        this.externalDeclarations.push({
            name, returnType, parameters, sourceModule
        });
    }
    
    toString(): string {
        let out = `; ModuleID = 'compiler'\n\n`;
        
        // Emit declarations first
        for (const decl of this.externalDeclarations) {
            const params = decl.parameters.join(', ');
            out += `declare ${decl.returnType} @${decl.name}(${params})\n`;
        }
        
        // Then definitions
        for (const fn of this.functions) {
            out += `define ${fn.returnType} @${fn.name}() {\n`;
            // ... function body ...
            out += `}\n`;
        }
        
        return out;
    }
}
```

---

## What Gets Generated

### Input Files

**math.ts:**
```typescript
export function add(a: i32, b: i32): i32 {
    return a + b;
}
```

**main.ts:**
```typescript
import { add } from './math';

function main(): i32 {
    return add(5, 3);
}
```

### Output: math.ll
```llvm
define i32 @add(i32 %a, i32 %b) {
entry:
  %sum = add i32 %a, %b
  ret i32 %sum
}
```

### Output: main.ll
```llvm
declare i32 @add(i32, i32)

define i32 @main() {
entry:
  %result = call i32 @add(i32 5, i32 3)
  ret i32 %result
}
```

### After Linking: combined.ll
```llvm
declare i32 @add(i32, i32)

define i32 @add(i32 %a, i32 %b) {
entry:
  %sum = add i32 %a, %b
  ret i32 %sum
}

define i32 @main() {
entry:
  %result = call i32 @add(i32 5, i32 3)
  ret i32 %result
}
```

---

## LLVM Concepts

### Declaration vs Definition

| Aspect | Declaration | Definition |
|--------|-------------|------------|
| Syntax | `declare returnType @name(params)` | `define returnType @name(params) { body }` |
| Meaning | "This symbol exists somewhere" | "Here's the actual implementation" |
| Where | Can be in any file | Must be in exactly one file |
| Usage | Referenced in another module | Implementation for the symbol |

### Example
```llvm
; Declaration - in main.ll
declare i32 @add(i32, i32)

; Definition - in math.ll (gets moved to combined.ll after linking)
define i32 @add(i32 %a, i32 %b) {
entry:
  %sum = add i32 %a, %b
  ret i32 %sum
}

; When we need to use the function in main.ll
define i32 @main() {
entry:
  %result = call i32 @add(i32 5, i32 3)  ; Calls the definition from math.ll
  ret i32 %result
}
```

---

## CLI Commands

### Compile Each File
```bash
compiler math.ts -o math.ll
compiler main.ts -o main.ll
```

### Link Files
```bash
# Option 1: Using llvm-link
llvm-link math.ll main.ll -o combined.ll

# Option 2: Compile to executable
llc -filetype=obj math.ll -o math.o
llc -filetype=obj main.ll -o main.o
clang math.o main.o -o myprogram
./myprogram
```

### Inspect Generated IR
```bash
cat math.ll
cat main.ll
cat combined.ll  # After linking
```

---

## Common Patterns

### Exporting a Function
```typescript
// math.ts
export function multiply(a: i32, b: i32): i32 {
    return a * b;
}

// Generates in math.ll:
// define i32 @multiply(i32 %a, i32 %b) { ... }
```

### Importing a Function
```typescript
// main.ts
import { multiply } from './math';

const result = multiply(3, 4);

// Generates in main.ll:
// declare i32 @multiply(i32, i32)
// ...
// call i32 @multiply(i32 3, i32 4)
```

### Multiple Imports
```typescript
// main.ts
import { add, subtract, multiply } from './math';

// Generates in main.ll:
// declare i32 @add(i32, i32)
// declare i32 @subtract(i32, i32)
// declare i32 @multiply(i32, i32)
```

### From Different Modules
```typescript
// main.ts
import { add } from './math';
import { format } from './utils';

// Generates:
// declare i32 @add(i32, i32)        ; from ./math
// declare void @format(...)         ; from ./utils
```

---

## Troubleshooting

### Error: "undefined reference to `@add'"
**Problem:** Declaration in one file, definition doesn't exist in any file
**Solution:** Make sure you compiled all files and linked them together

### Error: "declaration conflicts with definition"
**Problem:** Signature mismatch between declare and define
**Solution:** Ensure the parameter types and return type match exactly

### Error: "undefined reference to @_start" or similar
**Problem:** Missing main function or entry point not found
**Solution:** Ensure you have a `main` function that matches the expected signature

---

## What's Next?

To make this production-ready:

1. **Module Resolver** - Resolve `./math` to actual file paths
2. **CLI Updates** - Accept multiple files and link automatically
3. **Type Metadata** - Export type information across modules
4. **Dependency Detection** - Find all imports automatically
5. **Build System** - Orchestrate multi-file compilation

Multi-file compilation is done. Open tasks: see `ROADMAP.md`.

---

## See Also

- 📖 [Multi-File Compilation Theory](docs/multi-file-compilation.md)
- 📊 [Visual Diagrams](docs/visual-guide.md)
- 💡 [Working Examples](examples/)
- 📝 [Full Summary](MULTI_FILE_SUMMARY.md)
