/**
 * Native Class Extension (compatibility shim)
 *
 * `native class` is part of the core now: the parser registers the modifier (and the `'use native'`
 * file directive), and the struct class pipeline (`type-inference/class.ts`, `class-declaration-emit.ts`)
 * compiles it. This module stays so existing configs / `-e native-class` keep working.
 *
 *     native class Vec { x: number; ... }   // fixed layout, vtable dispatch, accessors, statics, erased generics
 *     class Foo { ... }                     // ECMAScript object semantics (prototype chain)
 */

import type { Extension } from '../core/extension-loader/extension-loader.js';
import type { LLVMIRType } from '../llvm-adapter/llvm-ir-ast.js';
import type { LocatedASTNode } from '../shared/extensions.js';
import type { ClassDeclaration } from '../parser/statements/index.js';

export const NATIVE_MODIFIER = 'native';

export function isNativeClass(node: LocatedASTNode): boolean
{
    return 'statementKind' in node
        && node.statementKind === 'class-declaration'
        && !!(node as ClassDeclaration<any>).modifiers?.isNative;
}

export const NativeClassExtension: Extension<LLVMIRType> = {
    metadata: {
        name: 'native-class',
        version: '2.0.0',
        description: 'Compatibility shim: `native class` is built in',
    },
    plugins: [],
};

export default NativeClassExtension;
