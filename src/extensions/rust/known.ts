import { i32Type, neverType, type RustType } from './types.js';

/** the functions of the standard library a program can call: they are in its compiled crates */
export interface LibraryFunction
{
    kind: 'library';
    path: string[];
    parameters: RustType[];
    returnType: RustType;
}

export const libraryFunctions: LibraryFunction[] = [
    { kind: 'library', path: ['std', 'process', 'exit'], parameters: [i32Type], returnType: neverType },
    { kind: 'library', path: ['std', 'process', 'abort'], parameters: [], returnType: neverType },
];
