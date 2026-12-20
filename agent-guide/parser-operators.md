# Parser and operators

Part of the `compiler` agent guide. Start from `AGENTS.md` (the rules and commands); section numbers below are the ones used across the guide.

---

## 6. Parser (phase `parse`)

### 6.1 Building blocks (`src/parser/parser.ts`)
- **`StringCursor`**: wraps the source string plus an `offset`. Main methods:
  - `read(s)` consumes `s` if present;
  - `exec(regex)` matches only at the current offset;
  - `freeze()` returns a copy for look-ahead;
  - `skipWhitespaceAndComments(tokens)`;
  - `getPosition()`.
  - **Look-ahead pattern:** do `const view = source.freeze()`, test on `view`, and never move `source` inside `can_parse`.
- **`ParseContext`**: holds a **mode stack** (`enterMode(m)` / `exitMode(m)` / `currentMode`), plus `tokens[]`, which records `{start, end, type}` for semantic highlighting.
- **Modes in use:** `program`, `declaration`, `statements`, `expressions`, `type`, `type-definition`, `parameter`, `exports`, `class-members`, `comments`, `function`. A plugin's `can_parse` normally starts with `if (context.currentMode !== 'expressions') return false;`.

### 6.2 Parse loop
1. `Parser.parse` in mode `program` calls `parseProgram`, which parses each top-level statement in mode **`declaration`**.
2. `StatementDeclarationPlugin` (registered by Base) accepts a `declaration` and calls `parser.parseStatement`, which switches to mode **`statements`**.
3. Statement plugins (if, return, function, class, …) match keywords in `statements` mode. `ExpressionStatementPlugin` is the catch-all fallback.
4. `parser.parseExpression(source, ctx, minPrecedence = 1)` enters **`expressions`** and runs the **Pratt loop** `parseWithPostfix`:
   - **prefix/atom step**: `parse()` with no `previous`. Number, identifier, string, `(`, and prefix operators such as `!x`, `-x` and `await` are handled here.
   - **postfix loop** (`parsePostFix`): keep asking `findPostfixPlugin` for a plugin with `isPostfix = true` that accepts `previous`. Those plugins are `InfixPlugin` (all binary operators), `DelimitedPlugin` (calls `f(…)`, indexing `a[…]`, ternary `?:`), `SuffixPlugin`, `MemberPlugin` and `NonNullAssertionPlugin`. Each one compares the matched operator's precedence with `minPrecedence` **inside its own `can_parse`**.
5. `parser.parseType(...)` enters **`type`** mode, which handles type annotations. Type plugins return `Type` objects directly.

**Precedence rule:** an operator matches only if `operator.precedence > minPrecedence`. The right operand is parsed with `precedence` for a left-associative operator, or `precedence - 1` for a right-associative one. A **prefix** operator must parse its operand with its own precedence, or `!x || y` would wrongly parse as `!(x || y)`.

### 6.3 Keywords and tokens
- `parser.reservedKeywords` holds words that can never be identifiers. Every registered operator symbol is added to it. `parser.nonReservedKeywords` holds contextual keywords, such as `native`.
- `Token` (`src/parser/helpers/token.ts`): `new Token('if')` provides `can_parse(source, follow?)`, `parse(source, follow?)` and `registerKeyword(parser)`. A word token whose last character is alphanumeric requires a non-word character after it by default, so `if` does not match `iffy`.
- `parser.registerDelimiterPair(open, close, type, exclusive)` teaches `fastForwardToClosingPair` how brackets and strings nest. Delimited operators use it to look ahead.

### 6.4 Ambiguity
If two parser plugins accept the same input and neither has a higher `precedence`, parsing stops with a detailed **"Multiple plugins matched"** diagnostic. An optional `describeMatch()` on a plugin improves that message. To fix it, make one of the `can_parse` checks stricter (mode, `previous`, look-ahead), or give one plugin a higher `precedence`. `IdentifierPlugin` has `precedence = -1`, so keywords beat it.


---

## 7. Operators (`OperatorRegistry`)

### 7.1 Declaring operators
The `Operator` type is defined in `src/compiler/semantic/plugins/type-inference/_types.ts`. An operator is a **function type** (`kind: 'function'`, `parameters`, `returnType`, optional `typeParams`) **plus parsing metadata**:

| Field | Meaning |
|---|---|
| `operator` | Symbol. For `delimited`/`ternary` it's a comma-separated list of tokens: `'(,)'` (call), `'[,]'` (index), `'?,:'` (ternary), `'extends,?,:'` (conditional type), `'?.(,)'` |
| `type` | `'infix' \| 'prefix' \| 'suffix' \| 'delimited' \| 'ternary' \| 'implicit' \| 'explicit'` |
| `precedence`, `associativity` | Pratt binding power. **All overloads of a symbol must agree.** |
| `parsingModes` | Modes where the symbol is recognised (`['expressions']`, `['type']`, …). Required; registering throws if it is missing. |
| `tokenType` | Highlighting token type (`'operator'`, `'keyword'`, …) |
| `follow` | Regex that must follow the symbol, e.g. `/(?!\+)/` so `+` doesn't match `++` |
| `parameters[i].parsingMode` | Switches mode for that operand, e.g. the right side of `as` is parsed as a `type` |
| `commutative` | Registry adds a mirrored overload (params swapped) at registration time |
| `assignable` | Registry derives the compound operator `op=`. **`=` must be registered first**; `BaseExtension` registers it. |
| `shortCircuit` | `'whenTrue'` (`&&`) or `'whenFalse'` (`\|\|`): apply left operand's narrowing while inferring the right |
| `parse(ctx, ...operands)` | Build a custom AST node at parse time (instead of a `BinaryExpression`/`UnaryExpression`) |
| `replace(ctx, ...operands)` | Desugar during **type inference** (e.g. `=` → `AssignmentExpression`, `??` → ternary, string `+` → `ECMAScriptString.concat` call) |
| `narrow(leftT, rightT, leftKey, rightKey)` | Return a `NarrowType` describing what a true/false result implies (see 8.4 in `types.md`) |
| `emit(ctx, operands, expr)` | The LLVM code of an infix operator (`BinaryOperatorEmit`; the built-in ones are in `src/compiler/plugins/operator-emit/`). For prefix and implicit `<>` cast operators it is `emit(ctx, value, expr, opts)`, called by `UnaryExpressionEmitPlugin` |
| `appliesTo(previous)` | Extra parse-time gate (e.g. call `(…)` doesn't apply after a constant) |

Then register the array:

```ts
import { operatorPlugin } from '../shared/operator-registry.js';
plugins: [ operatorPlugin(...myOperators) ]
```

`operatorPlugin` returns an "option plugin". Its `initializeOptions(options)` calls `options.operators.registerAll(ops)`, and that happens when `loader.initializeOptions(...)` runs.

### 7.2 How the parser and type inference use the registry
- **Parser:** `operators.can_parse(cursor, mode)` returns the groups `{ token, follow, operators[] }`. They are sorted **longest token first**, so `===` is tried before `==`.
- **Type inference:** `operators.getAllForSymbol(sym)`, or the `overloads` the parser attached to the node, gives the candidates. `findOverload` then picks the best one using the operand types.

### 7.3 Current precedence table (higher binds tighter)
| Prec | Operators |
|---|---|
| 2 | `=` (right-assoc), compound `+=` etc. (copy `=`'s precedence), `=>`, ternary `?:` |
| 5 | `as`, `satisfies`, `is`, `instanceof`, `??` |
| 10 | `\|\|` |
| 15 | `&&` |
| 20 | `\|` (bitwise, and union in type mode) |
| 25 | `^` |
| 30 | `&` (bitwise, and intersection in type mode) |
| 45 | `==`, `===`, `!=`, `!==`, `keyof` (type prefix) |
| 50 | `<`, `<=`, `>`, `>=`, `in`, `extends ? :` (type) |
| 55 | `<<`, `>>`, `>>>` |
| 60 | `+`, `-` |
| 70 | `*`, `/`, `%` |
| 80 | `**` (right-assoc) |
| 90 | `!`, `await`, `~` (prefix) |
| 100 | call `(…)`, index `[…]`, `?.`, `throw` |

Where the declarations live:
- number: `src/compiler/plugins/ecmascript-base/number.operators.ts`
- u32 / u8 / i1: `u32.operators.ts`, `u8.operators.ts`, `i1.ts`, registered by the LLVM extension
- boolean: `boolean.ts`
- string: `string.operators.ts`
- comparisons / `keyof`: `_narrowing.ts`
- `as`, `??`, `?.`, `in`, `is`, `instanceof`, `=>`, `[,]` and others: inline in `src/extensions/typescript.ts`
- call: `src/parser/plugins/call-plugin.ts`
- ternary: `ternary-plugin.ts`
- union / intersection: `src/parser/plugins/type/*.ts`
