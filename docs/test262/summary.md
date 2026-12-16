# test262 results

2026-12-16, 101775 tests (a file counts once per mode), 9726 compiles, 1598 s.
Score = pass / all tests, skipped ones included: the number that has to reach 100 %. Run score = pass / tests not skipped.

Run on commit 3bf0eacd. **The crash column over-counts.** When a batch program dies outside a test, the runner records every test left in the
batch as `crash: no result printed`. The 1,181 files behind the crashes, timeouts and lost passes were re-run one per program: 6,614 pass (6.5%, run
score 11.4%), 5,127 fail, 1,354 crash (30 of them are failures the runner cannot parse), 10 timeouts. The tables below and `results.jsonl.gz` are the
unchanged batch run, so that they compare with the earlier entries, which were recorded the same way.

| Directory | Score | Run score | pass | fail | compile-error | crash | timeout | skip |
|---|---|---|---|---|---|---|---|---|
| annexB/built-ins | 2.1% | 3.3% | 10 | 34 | 238 | 20 | 0 | 180 |
| annexB/language | 5.8% | 6.6% | 52 | 31 | 692 | 13 | 2 | 105 |
| built-ins/AbstractModuleSource | 0.0% | - | 0 | 0 | 0 | 0 | 0 | 16 |
| built-ins/AggregateError | 8.0% | 15.4% | 4 | 10 | 12 | 0 | 0 | 24 |
| built-ins/Array | 4.8% | 5.5% | 294 | 293 | 4553 | 237 | 0 | 752 |
| built-ins/ArrayBuffer | 0.0% | 0.0% | 0 | 72 | 206 | 30 | 0 | 134 |
| built-ins/ArrayIteratorPrototype | 0.0% | 0.0% | 0 | 0 | 38 | 0 | 0 | 10 |
| built-ins/AsyncDisposableStack | 0.0% | 0.0% | 0 | 0 | 88 | 0 | 0 | 120 |
| built-ins/AsyncFromSyncIteratorPrototype | 0.0% | 0.0% | 0 | 0 | 2 | 0 | 0 | 74 |
| built-ins/AsyncFunction | 0.0% | 0.0% | 0 | 0 | 22 | 0 | 0 | 14 |
| built-ins/AsyncGeneratorFunction | 0.0% | 0.0% | 0 | 0 | 14 | 0 | 0 | 32 |
| built-ins/AsyncGeneratorPrototype | 0.0% | 0.0% | 0 | 0 | 4 | 0 | 0 | 92 |
| built-ins/AsyncIteratorPrototype | 0.0% | 0.0% | 0 | 0 | 6 | 0 | 0 | 20 |
| built-ins/Atomics | 0.0% | 0.0% | 0 | 0 | 156 | 0 | 0 | 622 |
| built-ins/BigInt | 9.1% | 13.2% | 14 | 16 | 76 | 0 | 0 | 48 |
| built-ins/Boolean | 13.9% | 17.1% | 14 | 20 | 48 | 0 | 0 | 19 |
| built-ins/DataView | 0.0% | 0.0% | 0 | 0 | 782 | 0 | 0 | 338 |
| built-ins/Date | 2.5% | 3.8% | 31 | 422 | 292 | 71 | 0 | 404 |
| built-ins/decodeURI | 0.0% | 0.0% | 0 | 2 | 44 | 0 | 0 | 64 |
| built-ins/decodeURIComponent | 0.0% | 0.0% | 0 | 2 | 46 | 0 | 0 | 64 |
| built-ins/DisposableStack | 0.0% | 0.0% | 0 | 0 | 122 | 0 | 0 | 64 |
| built-ins/encodeURI | 0.0% | 0.0% | 0 | 2 | 30 | 0 | 0 | 30 |
| built-ins/encodeURIComponent | 0.0% | 0.0% | 0 | 2 | 30 | 0 | 0 | 30 |
| built-ins/Error | 2.2% | 4.1% | 4 | 24 | 70 | 0 | 0 | 88 |
| built-ins/eval | 0.0% | 0.0% | 0 | 0 | 12 | 0 | 0 | 8 |
| built-ins/FinalizationRegistry | 0.0% | 0.0% | 0 | 0 | 64 | 0 | 0 | 30 |
| built-ins/Function | 2.1% | 2.8% | 19 | 77 | 589 | 4 | 0 | 204 |
| built-ins/GeneratorFunction | 0.0% | 0.0% | 0 | 0 | 26 | 0 | 0 | 20 |
| built-ins/GeneratorPrototype | 0.0% | 0.0% | 0 | 0 | 94 | 0 | 0 | 28 |
| built-ins/global | 21.4% | 22.2% | 12 | 5 | 37 | 0 | 0 | 2 |
| built-ins/Infinity | 30.0% | 37.5% | 3 | 2 | 3 | 0 | 0 | 2 |
| built-ins/isFinite | 20.0% | 23.1% | 6 | 18 | 2 | 0 | 0 | 4 |
| built-ins/isNaN | 13.3% | 16.7% | 4 | 18 | 2 | 0 | 0 | 6 |
| built-ins/Iterator | 0.3% | 0.3% | 4 | 8 | 1186 | 0 | 0 | 170 |
| built-ins/JSON | 16.9% | 19.6% | 56 | 91 | 124 | 15 | 0 | 46 |
| built-ins/Map | 8.9% | 12.5% | 36 | 83 | 154 | 16 | 0 | 116 |
| built-ins/MapIteratorPrototype | 0.0% | 0.0% | 0 | 0 | 16 | 0 | 0 | 6 |
| built-ins/Math | 25.7% | 50.0% | 168 | 4 | 164 | 0 | 0 | 318 |
| built-ins/NaN | 50.0% | 62.5% | 5 | 2 | 1 | 0 | 0 | 2 |
| built-ins/NativeErrors | 12.8% | 27.3% | 24 | 0 | 64 | 0 | 0 | 100 |
| built-ins/Number | 18.5% | 22.5% | 126 | 14 | 420 | 0 | 0 | 120 |
| built-ins/Object | 10.0% | 13.4% | 677 | 987 | 2840 | 544 | 0 | 1754 |
| built-ins/parseFloat | 46.3% | 49.0% | 50 | 2 | 16 | 34 | 0 | 6 |
| built-ins/parseInt | 29.1% | 30.8% | 32 | 44 | 24 | 4 | 0 | 6 |
| built-ins/Promise | 1.5% | 4.8% | 22 | 38 | 338 | 64 | 0 | 996 |
| built-ins/Proxy | 13.5% | 14.6% | 82 | 180 | 253 | 47 | 0 | 46 |
| built-ins/Reflect | 0.7% | 1.0% | 2 | 15 | 142 | 35 | 0 | 112 |
| built-ins/RegExp | 1.3% | 2.4% | 50 | 320 | 1050 | 626 | 0 | 1710 |
| built-ins/RegExpStringIteratorPrototype | 0.0% | 0.0% | 0 | 0 | 20 | 0 | 0 | 14 |
| built-ins/Set | 10.7% | 13.1% | 82 | 34 | 496 | 12 | 0 | 140 |
| built-ins/SetIteratorPrototype | 0.0% | 0.0% | 0 | 0 | 16 | 0 | 0 | 6 |
| built-ins/ShadowRealm | 0.0% | 0.0% | 0 | 0 | 88 | 0 | 0 | 40 |
| built-ins/SharedArrayBuffer | 0.0% | 0.0% | 0 | 0 | 162 | 0 | 0 | 46 |
| built-ins/String | 9.1% | 10.3% | 222 | 227 | 1531 | 184 | 1 | 278 |
| built-ins/StringIteratorPrototype | 0.0% | 0.0% | 0 | 0 | 8 | 0 | 0 | 6 |
| built-ins/SuppressedError | 9.1% | 16.7% | 4 | 8 | 12 | 0 | 0 | 20 |
| built-ins/Symbol | 8.3% | 14.5% | 16 | 10 | 82 | 2 | 0 | 82 |
| built-ins/Temporal | 0.0% | 0.0% | 0 | 0 | 5170 | 0 | 0 | 4082 |
| built-ins/ThrowTypeError | 0.0% | 0.0% | 0 | 0 | 24 | 0 | 0 | 4 |
| built-ins/TypedArray | 0.0% | 0.0% | 0 | 0 | 30 | 2 | 0 | 2858 |
| built-ins/TypedArrayConstructors | 0.0% | 0.0% | 0 | 16 | 48 | 0 | 0 | 1390 |
| built-ins/Uint8Array | 2.9% | 5.3% | 4 | 32 | 40 | 0 | 0 | 64 |
| built-ins/undefined | 16.7% | 20.0% | 2 | 2 | 5 | 1 | 0 | 2 |
| built-ins/WeakMap | 13.5% | 17.0% | 38 | 44 | 127 | 14 | 0 | 58 |
| built-ins/WeakRef | 12.1% | 19.4% | 7 | 2 | 18 | 9 | 0 | 22 |
| built-ins/WeakSet | 18.8% | 24.2% | 32 | 2 | 92 | 6 | 0 | 38 |
| harness | 17.1% | 51.3% | 40 | 16 | 22 | 0 | 0 | 156 |
| intl402 | 0.0% | - | 0 | 0 | 0 | 0 | 0 | 44 |
| intl402/Array | 0.0% | 0.0% | 0 | 0 | 4 | 0 | 0 | 0 |
| intl402/BigInt | 0.0% | 0.0% | 0 | 0 | 12 | 0 | 0 | 10 |
| intl402/Collator | 0.0% | 0.0% | 0 | 0 | 64 | 0 | 0 | 66 |
| intl402/Date | 0.0% | 0.0% | 0 | 4 | 6 | 0 | 0 | 14 |
| intl402/DateTimeFormat | 0.0% | 0.0% | 0 | 0 | 366 | 0 | 0 | 126 |
| intl402/DisplayNames | 0.0% | 0.0% | 0 | 0 | 86 | 0 | 0 | 28 |
| intl402/DurationFormat | 0.0% | 0.0% | 0 | 0 | 100 | 0 | 0 | 120 |
| intl402/FallbackSymbol | 0.0% | 0.0% | 0 | 0 | 4 | 0 | 0 | 0 |
| intl402/Intl | 0.0% | 0.0% | 0 | 0 | 58 | 0 | 0 | 74 |
| intl402/ListFormat | 0.0% | 0.0% | 0 | 0 | 118 | 0 | 0 | 44 |
| intl402/Locale | 0.0% | 0.0% | 0 | 0 | 274 | 0 | 0 | 108 |
| intl402/Number | 0.0% | 0.0% | 0 | 0 | 8 | 0 | 0 | 6 |
| intl402/NumberFormat | 0.0% | 0.0% | 0 | 0 | 320 | 0 | 0 | 182 |
| intl402/PluralRules | 0.0% | 0.0% | 0 | 0 | 54 | 0 | 0 | 52 |
| intl402/RelativeTimeFormat | 0.0% | 0.0% | 0 | 0 | 114 | 0 | 0 | 46 |
| intl402/Segmenter | 0.0% | 0.0% | 0 | 0 | 114 | 0 | 0 | 44 |
| intl402/String | 0.0% | 0.0% | 0 | 2 | 30 | 0 | 0 | 6 |
| intl402/Temporal | 0.0% | 0.0% | 0 | 0 | 1498 | 0 | 0 | 2634 |
| intl402/TypedArray | 0.0% | - | 0 | 0 | 0 | 0 | 0 | 2 |
| language/arguments-object | 0.0% | 0.0% | 0 | 2 | 308 | 0 | 0 | 150 |
| language/asi | 39.2% | 59.7% | 80 | 10 | 44 | 0 | 0 | 70 |
| language/block-scope | 18.8% | 62.8% | 54 | 0 | 32 | 0 | 0 | 201 |
| language/comments | 29.6% | 60.0% | 24 | 4 | 12 | 0 | 0 | 41 |
| language/computed-property-names | 29.2% | 29.2% | 28 | 20 | 48 | 0 | 0 | 0 |
| language/destructuring | 54.1% | 57.1% | 20 | 4 | 11 | 0 | 0 | 2 |
| language/directive-prologue | 24.2% | 29.4% | 15 | 5 | 31 | 0 | 0 | 11 |
| language/eval-code | 0.0% | 0.0% | 0 | 0 | 375 | 12 | 0 | 71 |
| language/export | 0.0% | - | 0 | 0 | 0 | 0 | 0 | 6 |
| language/expressions | 7.8% | 14.1% | 1694 | 664 | 9514 | 159 | 0 | 9599 |
| language/function-code | 56.9% | 56.9% | 160 | 39 | 82 | 0 | 0 | 0 |
| language/future-reserved-words | 60.0% | 100.0% | 51 | 0 | 0 | 0 | 0 | 34 |
| language/global-code | 2.7% | 5.0% | 2 | 4 | 34 | 0 | 0 | 35 |
| language/identifier-resolution | 27.3% | 30.0% | 6 | 2 | 12 | 0 | 0 | 2 |
| language/identifiers | 19.4% | 34.2% | 104 | 0 | 200 | 0 | 0 | 231 |
| language/import | 0.0% | - | 0 | 0 | 0 | 0 | 0 | 258 |
| language/keywords | 0.0% | - | 0 | 0 | 0 | 0 | 0 | 50 |
| language/line-terminators | 29.3% | 50.0% | 24 | 6 | 18 | 0 | 0 | 34 |
| language/literals | 27.4% | 67.5% | 285 | 33 | 81 | 23 | 0 | 619 |
| language/module-code | 0.0% | 0.0% | 0 | 0 | 2 | 0 | 0 | 1195 |
| language/punctuators | 0.0% | 0.0% | 0 | 0 | 2 | 0 | 0 | 20 |
| language/reserved-words | 7.4% | 14.3% | 4 | 24 | 0 | 0 | 0 | 26 |
| language/rest-parameters | 9.5% | 10.0% | 4 | 6 | 30 | 0 | 0 | 2 |
| language/source-text | 0.0% | 0.0% | 0 | 2 | 0 | 0 | 0 | 0 |
| language/statementList | 33.8% | 33.8% | 54 | 0 | 106 | 0 | 0 | 0 |
| language/statements | 6.4% | 12.9% | 1170 | 554 | 7278 | 86 | 2 | 9154 |
| language/types | 40.3% | 45.0% | 85 | 12 | 92 | 0 | 0 | 22 |
| language/white-space | 67.2% | 73.8% | 90 | 0 | 32 | 0 | 0 | 12 |
| **total** | 6.1% | 10.7% | 6202 | 4628 | 44757 | 2270 | 5 | 43913 |

## Most common failure and skip categories

- 17045 × compile-error: Could not infer type for …
- 10739 × skip: flag async
- 8806 × skip: harness propertyHelper.js
- 8720 × skip: negative parse
- 5636 × skip: harness temporalHelpers.js
- 3312 × skip: harness testTypedArray.js
- 3019 × compile-error: cannot access prototype on Array
- 2649 × compile-error: A … is only supported at the top level of a module
- 2444 × compile-error: A generator method (…) is not supported yet
- 2395 × compile-error: … cannot be used as a value
- 1975 × crash: no result printed
- 1658 × skip: flag module
- 1200 × skip: harness isConstructor.js
- 1148 × skip: harness regExpUtils.js
- 978 × compile-error: Fatal error: Error: Failed to find overload at (N)
- 724 × fail:  Expected an exception to be thrown but no exception was thrown at all
- 715 × compile-error: Unable to infer return type for call expression String
- 646 × fail: hasOwnProperty is not a function
- 642 × compile-error: Unable to infer return type for call expression C (semantic type: none)
- 544 × compile-error: Cannot resolve base class …
- 468 × compile-error: opt:: error: use of undefined value …
- 460 × compile-error: No plugin handled the input ([) at phase parse
- 438 × fail:  Expected a different error constructor
- 389 × compile-error: … is a native class: it exists only at compile time and cannot be used as a value
- 370 × skip: harness resizableArrayBufferUtils.js
- 364 × skip: harness testIntl.js
- 364 × compile-error: cannot access prototype on RegExp
- 354 × skip: harness testTypedArray.js, detachArrayBuffer.js
- 341 × compile-error: Failed to emit the initializer of variable …
- 329 × compile-error: No plugin handled the input ({) at phase parse
