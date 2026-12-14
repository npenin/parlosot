/**
 * Standard Library Handler
 * Handles imports from std:* modules and maps them to C library functions
 */

import type { LLVMIRFunction, LLVMIRModule } from '../../../llvm-adapter/llvm-ir-ast.js';
import type { LLVMCodeGenContext } from '../codeGenContext.js';

/**
 * Standard library module definitions
 * Maps module names to their C function declarations
 */

type FuncDef = Omit<LLVMIRFunction, 'kind' | 'blocks'> & { isGlobal?: boolean };

export const StandardLibraries = {
    'node:url': {
        fileURLToPath: { returnType: { kind: 'cstring' }, parameters: [{ name: 'url', type: { kind: 'cstring' } }], name: 'fileURLToPath' },
        pathTofileURL: { returnType: { kind: 'cstring' }, parameters: [{ name: 'path', type: { kind: 'cstring' } }], name: 'pathTofileURL' },
    },
    'node:fs/promises': {
    },
    'std:libc': {
        // Console I/O
        printf: { returnType: { kind: 'i32' }, parameters: [{ name: 'format', type: { kind: 'cstring' } }, { name: '...', type: { kind: 'vararg' } }], name: 'printf' },
        fprintf: { returnType: { kind: 'i32' }, parameters: [{ name: 'stream', type: { kind: 'cstring' } }, { name: 'format', type: { kind: 'cstring' } }, { name: '...', type: { kind: 'vararg' } }], name: 'fprintf' },
        puts: { returnType: { kind: 'i32' }, parameters: [{ name: 's', type: { kind: 'cstring' } }], name: 'puts' },
        putchar: { returnType: { kind: 'i32' }, parameters: [{ name: 'c', type: { kind: 'i32' } }], name: 'putchar' },

        // File I/O
        // FILE I/O
        fopen: {
            returnType: { kind: 'ptr', to: { kind: 'i8' } },           // FILE* — opaque
            parameters: [{ name: 'filename', type: { kind: 'cstring' } },   // ← was ptr to i8
            { name: 'mode', type: { kind: 'cstring' } }],  // ← was ptr to i8
            name: 'fopen'
        },

        fclose: {
            returnType: { kind: 'i32' },
            parameters: [{ name: 'stream', type: { kind: 'ptr', to: { kind: 'i8' } } }],  // FILE* — opaque
            name: 'fclose'
        },

        fread: {
            returnType: { kind: 'i32' },
            parameters: [{ name: 'ptr', type: { kind: 'ptr', to: { kind: 'i8' } } },   // raw buffer
            { name: 'size', type: { kind: 'i32' } },
            { name: 'count', type: { kind: 'i32' } },
            { name: 'stream', type: { kind: 'ptr', to: { kind: 'i8' } } }],  // FILE*
            name: 'fread'
        },

        fwrite: {
            returnType: { kind: 'i32' },
            parameters: [{ name: 'ptr', type: { kind: 'ptr', to: { kind: 'i8' } } },   // raw buffer
            { name: 'size', type: { kind: 'i32' } },
            { name: 'count', type: { kind: 'i32' } },
            { name: 'stream', type: { kind: 'ptr', to: { kind: 'i8' } } }],  // FILE*
            name: 'fwrite'
        },

        fgetc: {
            returnType: { kind: 'i32' },
            parameters: [{ name: 'stream', type: { kind: 'ptr', to: { kind: 'i8' } } }],  // FILE*
            name: 'fgetc'
        },

        fputc: {
            returnType: { kind: 'i32' },
            parameters: [{ name: 'c', type: { kind: 'i32' } },
            { name: 'stream', type: { kind: 'ptr', to: { kind: 'i8' } } }],  // FILE*
            name: 'fputc'
        },

        fgets: {
            returnType: { kind: 'ptr', to: { kind: 'i8' } },           // writable buffer returned
            parameters: [{ name: 's', type: { kind: 'ptr', to: { kind: 'i8' } } },   // writable buffer dest
            { name: 'n', type: { kind: 'i32' } },
            { name: 'stream', type: { kind: 'ptr', to: { kind: 'i8' } } }],  // FILE*
            name: 'fgets'
        },

        fputs: {
            returnType: { kind: 'i32' },
            parameters: [{ name: 's', type: { kind: 'cstring' } },                   // ← was ptr to i8
            { name: 'stream', type: { kind: 'ptr', to: { kind: 'i8' } } }],  // FILE*
            name: 'fputs'
        },

        // Standard streams
        stdin: { returnType: { kind: 'ptr', to: { kind: 'i8' } }, parameters: [], name: 'stdin', isGlobal: true },
        stdout: { returnType: { kind: 'ptr', to: { kind: 'i8' } }, parameters: [], name: 'stdout', isGlobal: true },
        stderr: { returnType: { kind: 'ptr', to: { kind: 'i8' } }, parameters: [], name: 'stderr', isGlobal: true },

        snprintf: {
            returnType: { kind: 'i32' },
            parameters: [{ name: 'buffer', type: { kind: 'ptr', to: { kind: 'i8' } } }, { name: 'size', type: { kind: 'i64' } },
            { name: 'format', type: { kind: 'cstring' } }, { name: '...', type: { kind: 'vararg' } }],
            name: 'snprintf'
        },

        // String Input
        getchar: { returnType: { kind: 'i32' }, parameters: [], name: 'getchar' },

        scanf: {
            returnType: { kind: 'i32' },
            parameters: [{ name: 'format', type: { kind: 'cstring' } },     // ← was ptr to i8
            { name: '...', type: { kind: 'vararg' } }],
            name: 'scanf'
        },

        gets: {
            returnType: { kind: 'ptr', to: { kind: 'i8' } },           // writable buffer returned
            parameters: [{ name: 's', type: { kind: 'ptr', to: { kind: 'i8' } } }],       // writable buffer dest
            name: 'gets'
        },

        // Memory Management — all opaque pointers, no cstring
        malloc: {
            returnType: { kind: 'ptr', to: { kind: 'i8' } },
            parameters: [{ name: 'size', type: { kind: 'i32' } }], name: 'malloc'
        },

        calloc: {
            returnType: { kind: 'ptr', to: { kind: 'i8' } },
            parameters: [{ name: 'count', type: { kind: 'i32' } },
            { name: 'size', type: { kind: 'i32' } }], name: 'calloc'
        },

        realloc: {
            returnType: { kind: 'ptr', to: { kind: 'i8' } },
            parameters: [{ name: 'ptr', type: { kind: 'ptr', to: { kind: 'i8' } } },
            { name: 'size', type: { kind: 'i32' } }], name: 'realloc'
        },

        free: {
            returnType: { kind: 'void' },
            parameters: [{ name: 'ptr', type: { kind: 'ptr', to: { kind: 'i8' } } }], name: 'free'
        },

        memcpy: {
            returnType: { kind: 'ptr', to: { kind: 'i8' } },
            parameters: [{ name: 'dest', type: { kind: 'ptr', to: { kind: 'i8' } } },    // raw buffer
            { name: 'src', type: { kind: 'ptr', to: { kind: 'i8' } } },    // raw buffer
            { name: 'n', type: { kind: 'i32' } }], name: 'memcpy'
        },

        // POSIX file-descriptor write (`console.error` writes to fd 2)
        write: {
            returnType: { kind: 'i32' },
            parameters: [{ name: 'fd', type: { kind: 'i32' } }, { name: 'buf', type: { kind: 'cstring' } }, { name: 'count', type: { kind: 'i32' } }],
            name: 'write'
        },

        // String Operations
        strlen: {
            returnType: { kind: 'i32' },
            parameters: [{ name: 's', type: { kind: 'cstring' } }],         // ← was ptr to i8
            name: 'strlen'
        },

        strcpy: {
            returnType: { kind: 'ptr', to: { kind: 'i8' } },
            parameters: [{ name: 'dest', type: { kind: 'ptr', to: { kind: 'i8' } } },     // writable buffer
            { name: 'src', type: { kind: 'cstring' } }],      // ← was ptr to i8
            name: 'strcpy'
        },

        strcat: {
            returnType: { kind: 'ptr', to: { kind: 'i8' } },
            parameters: [{ name: 'dest', type: { kind: 'ptr', to: { kind: 'i8' } } },     // writable buffer
            { name: 'src', type: { kind: 'cstring' } }],      // ← was ptr to i8
            name: 'strcat'
        },

        strcmp: {
            returnType: { kind: 'i32' },
            parameters: [{ name: 'lhs', type: { kind: 'cstring' } },        // ← was ptr to i8
            { name: 'rhs', type: { kind: 'cstring' } }],       // ← was ptr to i8
            name: 'strcmp'
        },

        // `process.argv` helpers: defined in the module that has `main` (see `process-entry.ts`)
        tsn_process_argc: { returnType: { kind: 'i32' }, parameters: [], name: 'tsn_process_argc' },
        tsn_process_argv_at: { returnType: { kind: 'cstring' }, parameters: [{ name: 'index', type: { kind: 'i32' } }], name: 'tsn_process_argv_at' },

        tsn_target_triple: { returnType: { kind: 'cstring' }, parameters: [], name: 'tsn_target_triple' },
        getenv: { returnType: { kind: 'cstring' }, parameters: [{ name: 'name', type: { kind: 'cstring' } }], name: 'getenv' },
        getcwd: { returnType: { kind: 'cstring' }, parameters: [{ name: 'buffer', type: { kind: 'ptr', to: { kind: 'i8' } } }, { name: 'size', type: { kind: 'i32' } }], name: 'getcwd' },

        // Process Control
        system: { returnType: { kind: 'i32' }, parameters: [{ name: 'command', type: { kind: 'cstring' } }], name: 'system' },
        remove: { returnType: { kind: 'i32' }, parameters: [{ name: 'path', type: { kind: 'cstring' } }], name: 'remove' },
        getpid: { returnType: { kind: 'i32' }, parameters: [], name: 'getpid' },
        time: { returnType: { kind: 'i64' }, parameters: [{ name: 'result', type: { kind: 'ptr', to: { kind: 'i8' } } }], name: 'time' },
        usleep: { returnType: { kind: 'i32' }, parameters: [{ name: 'microseconds', type: { kind: 'i32' } }], name: 'usleep' },
        longjmp: { returnType: { kind: 'void' }, parameters: [{ name: 'env', type: { kind: 'ptr', to: { kind: 'i8' } } }, { name: 'value', type: { kind: 'i32' } }], name: 'longjmp' },
        exit: { returnType: { kind: 'void' }, parameters: [{ name: 'status', type: { kind: 'i32' } }], name: 'exit' },
        abort: { returnType: { kind: 'void' }, parameters: [], name: 'abort' },

        // Math
        atof: { returnType: { kind: 'double' }, parameters: [{ name: 'text', type: { kind: 'ptr', to: { kind: 'i8' } } }], name: 'atof' },
        sqrt: { returnType: { kind: 'double' }, parameters: [{ name: 'x', type: { kind: 'double' } }], name: 'sqrt' },
        pow: { returnType: { kind: 'double' }, parameters: [{ name: 'x', type: { kind: 'double' } }, { name: 'y', type: { kind: 'double' } }], name: 'pow' },
        sin: { returnType: { kind: 'double' }, parameters: [{ name: 'x', type: { kind: 'double' } }], name: 'sin' },
        cos: { returnType: { kind: 'double' }, parameters: [{ name: 'x', type: { kind: 'double' } }], name: 'cos' },
        abs: { returnType: { kind: 'i32' }, parameters: [{ name: 'x', type: { kind: 'i32' } }], name: 'abs' },
        floor: { returnType: { kind: 'double' }, parameters: [{ name: 'x', type: { kind: 'double' } }], name: 'floor' },
        ceil: { returnType: { kind: 'double' }, parameters: [{ name: 'x', type: { kind: 'double' } }], name: 'ceil' },
        trunc: { returnType: { kind: 'double' }, parameters: [{ name: 'x', type: { kind: 'double' } }], name: 'trunc' },
        fabs: { returnType: { kind: 'double' }, parameters: [{ name: 'x', type: { kind: 'double' } }], name: 'fabs' },
        log: { returnType: { kind: 'double' }, parameters: [{ name: 'x', type: { kind: 'double' } }], name: 'log' },
        exp: { returnType: { kind: 'double' }, parameters: [{ name: 'x', type: { kind: 'double' } }], name: 'exp' },
        tan: { returnType: { kind: 'double' }, parameters: [{ name: 'x', type: { kind: 'double' } }], name: 'tan' },
        atan: { returnType: { kind: 'double' }, parameters: [{ name: 'x', type: { kind: 'double' } }], name: 'atan' },
        asin: { returnType: { kind: 'double' }, parameters: [{ name: 'x', type: { kind: 'double' } }], name: 'asin' },
        acos: { returnType: { kind: 'double' }, parameters: [{ name: 'x', type: { kind: 'double' } }], name: 'acos' },
        atan2: { returnType: { kind: 'double' }, parameters: [{ name: 'y', type: { kind: 'double' } }, { name: 'x', type: { kind: 'double' } }], name: 'atan2' },
        fmod: { returnType: { kind: 'double' }, parameters: [{ name: 'x', type: { kind: 'double' } }, { name: 'y', type: { kind: 'double' } }], name: 'fmod' },
    }
} satisfies Record<string, Record<string, FuncDef>>;


export type StdLibModule = keyof typeof StandardLibraries;
export type StdLibFunction<M extends StdLibModule> = keyof typeof StandardLibraries[M];

/**
 * Check if a module path is a standard library import
 */
export function isStandardLibrary(modulePath: string): modulePath is StdLibModule
{
    return modulePath in StandardLibraries;
}

/**
 * Get the standard library module definition
 */
export function getStandardLibrary(modulePath: string): Record<string, FuncDef>
{
    // (a parameter typed by the union of the module names does not survive native compilation: the name is a plain string here)
    return (StandardLibraries as Record<string, unknown>)[modulePath] as Record<string, FuncDef>;
}

/**
 * Declare a standard library function in the LLVM context
 */
export function declareStandardLibraryFunction(
    context: LLVMCodeGenContext,
    modulePath: StdLibModule,
    functionName: string,
    localName?: string,
    options: { declareExternal?: boolean } = {}
): void
{
    const stdlib = getStandardLibrary(modulePath);

    if (!stdlib)
    {
        throw new Error(`Unknown standard library module: ${modulePath}`);
    }

    const funcDef = stdlib[functionName as keyof typeof stdlib];
    if (!funcDef)
    {
        throw new Error(`Unknown function '${functionName}' in ${modulePath}`);
    }

    // const { returnType, params, cName, isGlobal } = funcDef as any;

    if ('isGlobal' in funcDef && funcDef.isGlobal)
    {
        // TODO: Global variables like stdin/stdout/stderr need special handling
        // For now, we skip them and document as a limitation
        // To implement: add globalDeclarations array to IRModule
        // context.module.declareExternalGlobal(name, returnType);

        // Register the mapping so it can be referenced
        const name = localName || functionName;
        context.registerImportMapping(name, name);

        // Register in variable scope
        context.registerVariable({
            name,
            type: { kind: 'native', native: funcDef.returnType },
            mutable: false,
            isExternal: true,
            ssa: name,
            exported: false,
        });
    }
    else
    {
        if (options.declareExternal !== false)
        {
            // Declare as external function
            context.module.functions.push({ kind: 'function', ...funcDef, blocks: [], linkage: 'external' });
        }

        // Register the mapping so calls use the C function name
        const name = localName || functionName;
        context.registerImportMapping(name, name);

        // Register in variable scope so it can be called
        context.registerVariable({
            name,
            type: { kind: 'native', native: funcDef.returnType },
            mutable: false,
            isExternal: true,
            ssa: name, // Store the C function name
            exported: false,
        });
    }
}

export function declareStandardLibraryExternal(
    module: LLVMIRModule,
    modulePath: StdLibModule,
    functionName: string
): void
{
    const stdlib = getStandardLibrary(modulePath);

    if (!stdlib)
    {
        throw new Error(`Unknown standard library module: ${modulePath}`);
    }

    const funcDef = stdlib[functionName as keyof typeof stdlib];
    if (!funcDef)
    {
        throw new Error(`Unknown function '${functionName}' in ${modulePath}`);
    }

    const { returnType, parameters, name, isGlobal } = funcDef as FuncDef;

    if (!isGlobal)
    {
        module.functions.push({ kind: 'function', name: name, returnType: returnType, parameters, blocks: [], linkage: 'external' });
    }
}

/**
 * Example usage in your code:
 * 
 * ```typescript
 * // user code:
 * import { printf, malloc, free } from 'std:libc';
 * 
 * function main(): i32 {
 *     printf("Hello, World!\n");
 *     let ptr = malloc(100);
 *     free(ptr);
 *     return 0;
 * }
 * ```
 * 
 * Generated LLVM IR:
 * ```llvm
 * declare i32 @printf(i8*, ...)
 * declare i8* @malloc(i32)
 * declare void @free(i8*)
 * 
 * define i32 @main() {
 *     %1 = call i32 (i8*, ...) @printf(i8* getelementptr inbounds ([15 x i8], [15 x i8]* @.str.0, i32 0, i32 0))
 *     %2 = call i8* @malloc(i32 100)
 *     call void @free(i8* %2)
 *     ret i32 0
 * }
 * 
 * @.str.0 = private unnamed_addr constant [15 x i8] c"Hello, World!\0A\00"
 * ```
 */
