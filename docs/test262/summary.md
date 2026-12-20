# test262 results

2026-12-20, 101775 tests (a file counts once per mode), 8828 compiles, 1603 s.
Score = pass / all tests, skipped ones included: the number that has to reach 100 %. Run score = pass / tests not skipped.

Run on commit e6f6b7bd. Against d4fd5a90: 1,638 tests pass now and 8 stopped passing (`Array/prototype/sort/S15.4.4.11_A2.1_T3.js` and
`A2.2_T1`–`T3`, both modes). Those 8 passed only because `a[i]` with a `var` index read `undefined` (fixed by f9db1274); `sort` with a compare
function leaves a string array unchanged, before and after. Each fails the same way with the test alone in a program.

| Directory | Score | Run score | pass | fail | compile-error | crash | timeout | skip |
|---|---|---|---|---|---|---|---|---|
| annexB/built-ins | 2.5% | 4.0% | 12 | 46 | 238 | 6 | 0 | 180 |
| annexB/language | 6.1% | 7.0% | 55 | 35 | 692 | 6 | 2 | 105 |
| built-ins/AbstractModuleSource | 0.0% | - | 0 | 0 | 0 | 0 | 0 | 16 |
| built-ins/AggregateError | 12.0% | 23.1% | 6 | 8 | 12 | 0 | 0 | 24 |
| built-ins/Array | 5.4% | 6.2% | 333 | 407 | 4477 | 160 | 0 | 752 |
| built-ins/ArrayBuffer | 0.0% | 0.0% | 0 | 134 | 158 | 16 | 0 | 134 |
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
| built-ins/Date | 6.7% | 10.0% | 82 | 420 | 292 | 22 | 0 | 404 |
| built-ins/decodeURI | 0.0% | 0.0% | 0 | 2 | 44 | 0 | 0 | 64 |
| built-ins/decodeURIComponent | 0.0% | 0.0% | 0 | 2 | 46 | 0 | 0 | 64 |
| built-ins/DisposableStack | 0.0% | 0.0% | 0 | 0 | 122 | 0 | 0 | 64 |
| built-ins/encodeURI | 0.0% | 0.0% | 0 | 2 | 30 | 0 | 0 | 30 |
| built-ins/encodeURIComponent | 0.0% | 0.0% | 0 | 2 | 30 | 0 | 0 | 30 |
| built-ins/Error | 4.3% | 8.2% | 8 | 20 | 70 | 0 | 0 | 88 |
| built-ins/eval | 0.0% | 0.0% | 0 | 0 | 12 | 0 | 0 | 8 |
| built-ins/FinalizationRegistry | 0.0% | 0.0% | 0 | 0 | 64 | 0 | 0 | 30 |
| built-ins/Function | 2.4% | 3.0% | 21 | 77 | 589 | 2 | 0 | 204 |
| built-ins/GeneratorFunction | 0.0% | 0.0% | 0 | 0 | 26 | 0 | 0 | 20 |
| built-ins/GeneratorPrototype | 0.0% | 0.0% | 0 | 0 | 94 | 0 | 0 | 28 |
| built-ins/global | 21.4% | 22.2% | 12 | 5 | 37 | 0 | 0 | 2 |
| built-ins/Infinity | 30.0% | 37.5% | 3 | 2 | 3 | 0 | 0 | 2 |
| built-ins/isFinite | 20.0% | 23.1% | 6 | 18 | 2 | 0 | 0 | 4 |
| built-ins/isNaN | 13.3% | 16.7% | 4 | 18 | 2 | 0 | 0 | 6 |
| built-ins/Iterator | 0.3% | 0.3% | 4 | 8 | 1186 | 0 | 0 | 170 |
| built-ins/JSON | 19.3% | 22.4% | 64 | 114 | 104 | 4 | 0 | 46 |
| built-ins/Map | 9.9% | 13.8% | 40 | 85 | 154 | 10 | 0 | 116 |
| built-ins/MapIteratorPrototype | 0.0% | 0.0% | 0 | 0 | 16 | 0 | 0 | 6 |
| built-ins/Math | 25.7% | 50.0% | 168 | 4 | 164 | 0 | 0 | 318 |
| built-ins/NaN | 50.0% | 62.5% | 5 | 2 | 1 | 0 | 0 | 2 |
| built-ins/NativeErrors | 12.8% | 27.3% | 24 | 0 | 64 | 0 | 0 | 100 |
| built-ins/Number | 18.5% | 22.5% | 126 | 14 | 420 | 0 | 0 | 120 |
| built-ins/Object | 19.6% | 26.4% | 1332 | 662 | 2818 | 236 | 0 | 1754 |
| built-ins/parseFloat | 68.5% | 72.5% | 74 | 12 | 14 | 2 | 0 | 6 |
| built-ins/parseInt | 34.5% | 36.5% | 38 | 46 | 20 | 0 | 0 | 6 |
| built-ins/Promise | 1.6% | 5.2% | 24 | 56 | 326 | 56 | 0 | 996 |
| built-ins/Proxy | 14.8% | 16.0% | 90 | 195 | 253 | 24 | 0 | 46 |
| built-ins/Reflect | 4.6% | 7.2% | 14 | 34 | 142 | 4 | 0 | 112 |
| built-ins/RegExp | 3.6% | 6.5% | 134 | 424 | 1046 | 442 | 0 | 1710 |
| built-ins/RegExpStringIteratorPrototype | 0.0% | 0.0% | 0 | 0 | 20 | 0 | 0 | 14 |
| built-ins/Set | 11.0% | 13.5% | 84 | 34 | 494 | 12 | 0 | 140 |
| built-ins/SetIteratorPrototype | 0.0% | 0.0% | 0 | 0 | 16 | 0 | 0 | 6 |
| built-ins/ShadowRealm | 0.0% | 0.0% | 0 | 0 | 88 | 0 | 0 | 40 |
| built-ins/SharedArrayBuffer | 0.0% | 0.0% | 0 | 0 | 162 | 0 | 0 | 46 |
| built-ins/String | 12.0% | 13.5% | 293 | 341 | 1519 | 12 | 0 | 278 |
| built-ins/StringIteratorPrototype | 0.0% | 0.0% | 0 | 0 | 8 | 0 | 0 | 6 |
| built-ins/SuppressedError | 13.6% | 25.0% | 6 | 6 | 12 | 0 | 0 | 20 |
| built-ins/Symbol | 8.3% | 14.5% | 16 | 10 | 80 | 4 | 0 | 82 |
| built-ins/Temporal | 0.0% | 0.0% | 0 | 0 | 5170 | 0 | 0 | 4082 |
| built-ins/ThrowTypeError | 0.0% | 0.0% | 0 | 0 | 24 | 0 | 0 | 4 |
| built-ins/TypedArray | 0.0% | 0.0% | 0 | 0 | 30 | 2 | 0 | 2858 |
| built-ins/TypedArrayConstructors | 0.0% | 0.0% | 0 | 16 | 44 | 4 | 0 | 1390 |
| built-ins/Uint8Array | 2.9% | 5.3% | 4 | 32 | 40 | 0 | 0 | 64 |
| built-ins/undefined | 16.7% | 20.0% | 2 | 2 | 5 | 1 | 0 | 2 |
| built-ins/WeakMap | 13.5% | 17.0% | 38 | 48 | 127 | 10 | 0 | 58 |
| built-ins/WeakRef | 20.7% | 33.3% | 12 | 2 | 18 | 4 | 0 | 22 |
| built-ins/WeakSet | 18.8% | 24.2% | 32 | 2 | 92 | 6 | 0 | 38 |
| harness | 17.1% | 51.3% | 40 | 18 | 20 | 0 | 0 | 156 |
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
| language/computed-property-names | 37.5% | 37.5% | 36 | 18 | 42 | 0 | 0 | 0 |
| language/destructuring | 54.1% | 57.1% | 20 | 4 | 11 | 0 | 0 | 2 |
| language/directive-prologue | 24.2% | 29.4% | 15 | 5 | 31 | 0 | 0 | 11 |
| language/eval-code | 0.0% | 0.0% | 0 | 0 | 375 | 12 | 0 | 71 |
| language/export | 0.0% | - | 0 | 0 | 0 | 0 | 0 | 6 |
| language/expressions | 11.0% | 19.8% | 2380 | 894 | 8720 | 37 | 0 | 9599 |
| language/function-code | 56.9% | 56.9% | 160 | 39 | 82 | 0 | 0 | 0 |
| language/future-reserved-words | 60.0% | 100.0% | 51 | 0 | 0 | 0 | 0 | 34 |
| language/global-code | 2.7% | 5.0% | 2 | 4 | 34 | 0 | 0 | 35 |
| language/identifier-resolution | 27.3% | 30.0% | 6 | 2 | 12 | 0 | 0 | 2 |
| language/identifiers | 19.4% | 34.2% | 104 | 0 | 200 | 0 | 0 | 231 |
| language/import | 0.0% | - | 0 | 0 | 0 | 0 | 0 | 258 |
| language/keywords | 0.0% | - | 0 | 0 | 0 | 0 | 0 | 50 |
| language/line-terminators | 29.3% | 50.0% | 24 | 6 | 18 | 0 | 0 | 34 |
| language/literals | 30.0% | 73.9% | 312 | 27 | 81 | 2 | 0 | 619 |
| language/module-code | 0.0% | 0.0% | 0 | 0 | 2 | 0 | 0 | 1195 |
| language/punctuators | 0.0% | 0.0% | 0 | 0 | 2 | 0 | 0 | 20 |
| language/reserved-words | 51.9% | 100.0% | 28 | 0 | 0 | 0 | 0 | 26 |
| language/rest-parameters | 14.3% | 15.0% | 6 | 8 | 26 | 0 | 0 | 2 |
| language/source-text | 0.0% | 0.0% | 0 | 2 | 0 | 0 | 0 | 0 |
| language/statementList | 33.8% | 33.8% | 54 | 0 | 106 | 0 | 0 | 0 |
| language/statements | 9.9% | 19.9% | 1812 | 706 | 6550 | 16 | 6 | 9154 |
| language/types | 40.3% | 45.0% | 85 | 12 | 92 | 0 | 0 | 22 |
| language/white-space | 67.2% | 73.8% | 90 | 0 | 32 | 0 | 0 | 12 |
| **total** | 8.4% | 14.8% | 8577 | 5150 | 43015 | 1112 | 8 | 43913 |

## Most common failure and skip categories

- 17037 × compile-error: Could not infer type for …
- 10739 × skip: flag async
- 8806 × skip: harness propertyHelper.js
- 8720 × skip: negative parse
- 5636 × skip: harness temporalHelpers.js
- 3312 × skip: harness testTypedArray.js
- 3019 × compile-error: cannot access prototype on Array
- 2649 × compile-error: A … is only supported at the top level of a module
- 2444 × compile-error: A generator method (…) is not supported yet
- 2415 × compile-error: … cannot be used as a value
- 1658 × skip: flag module
- 1200 × skip: harness isConstructor.js
- 1148 × skip: harness regExpUtils.js
- 1112 × crash: S N
- 978 × compile-error: Fatal error: Error: Failed to find overload at (N)
- 873 × fail:  Expected an exception to be thrown but no exception was thrown at all
- 715 × compile-error: Unable to infer return type for call expression String
- 590 × fail:  Expected a different error constructor
- 544 × compile-error: Cannot resolve base class …
- 460 × compile-error: No plugin handled the input ([) at phase parse
- 391 × compile-error: … is a native class: it exists only at compile time and cannot be used as a value
- 370 × skip: harness resizableArrayBufferUtils.js
- 364 × skip: harness testIntl.js
- 364 × compile-error: cannot access prototype on RegExp
- 354 × skip: harness testTypedArray.js, detachArrayBuffer.js
- 329 × compile-error: No plugin handled the input ({) at phase parse
- 326 × compile-error: No plugin handled the input (s) at phase parse
- 324 × compile-error: Could not determine the type of property … of class C$tN
- 300 × compile-error: cannot access prototype on Number
- 285 × compile-error: Unable to infer return type for call expression Object
