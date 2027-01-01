/**
 * What the architecture ratchet (`ratchet.test.ts`) counts in the sources: the folder classification, the imports that cross
 * the core boundary, and the runtime type, method and operator names written as string literals.
 *
 * A violation is a line of text without a line number, with the number of times it occurs: moving code inside a file changes
 * nothing, and two branches rarely touch the same entry of a baseline.
 */
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isBinaryExpression, isCallExpression, isCaseClause, isExportDeclaration, isImportDeclaration, isImportTypeNode, isNoSubstitutionTemplateLiteral, isStringLiteral, isSwitchStatement, isTypeOfExpression } from 'typescript/unstable/ast/is';
import { SyntaxKind, type Node } from 'typescript/unstable/ast';
import { API } from 'typescript/unstable/sync';

/** the repository root (this file runs from `dist/test/architecture/`) */
export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/**
 * core: the engine. generic: plugins any language may use. language: what knows one source language or its runtime.
 * composition: the programs and entry points that assemble the extensions.
 */
export type Layer = 'core' | 'generic' | 'language' | 'composition';

/** the first rule that matches wins; a source file no rule matches fails the test, so a new folder gets classified */
const layers: [RegExp, Layer][] = [
    [/^src\/core\//, 'core'],
    [/^src\/extensions\//, 'language'],
    [/^src\/compiler\/plugins\/(ecmascript|ecmascript-base|wasm-interop)\//, 'language'],
    [/^src\/(stdlib|ffi|native|wasm)\//, 'language'],
    [/^src\/(cli\/|cli\.ts$|cli-native\.ts$|index\.ts$|language-service\.ts$)/, 'composition'],
    [/^src\/parser\/plugins\//, 'generic'],
    [/^src\/compiler\/(plugins|semantic|llvm|javascript)\//, 'generic'],
    [/^src\/llvm-adapter\/serializer\/(\w+RenderPlugin|instruction-plugins)\.ts$/, 'generic'],
    [/^src\/(pipeline|shared|parser|llvm-adapter)\//, 'core'],
    [/^src\/compiler\/[^/]+$/, 'core'],
];

export function layerOf(file: string): Layer | undefined
{
    return layers.find(([pattern]) => pattern.test(file))?.[1];
}

/** where `i32`, `ptr` or `void` are the words of LLVM IR, not types of a source language */
const llvmVocabulary = /^src\/(llvm-adapter|compiler\/llvm)\//;

const words = (text: string) => text.split(' ');
const nameLists: [string, string[]][] = [
    ['type', words('string number boolean bigint symbol undefined null any unknown never void object')],
    ['native type', words('i1 i8 i16 i32 i64 i128 u8 u16 u32 u64 u128 f32 f64 ptr cstring')],
    ['runtime class', words('Object Function Array String Number Boolean BigInt Symbol Math JSON Date RegExp Error TypeError RangeError '
        + 'SyntaxError ReferenceError Map Set WeakMap WeakSet Promise Generator AsyncGenerator Iterator ArrayBuffer DataView Int8Array '
        + 'Uint8Array Uint8ClampedArray Int16Array Uint16Array Int32Array Uint32Array Float32Array Float64Array BigInt64Array BigUint64Array')],
    ['method', words('concat push pop shift unshift slice splice join split indexOf lastIndexOf includes charAt charCodeAt codePointAt '
        + 'substring toString valueOf forEach then next length')],
    ['operator', words('+ - * / % ** == != === !== < > <= >= && || ?? ! ~ & | ^ << >> >>> = += -= *= /= %= **= &&= ||= ??= <<= >>= >>>= '
        + '&= |= ^= ++ -- typeof instanceof in delete')],
];
const categories = new Map(nameLists.flatMap(([category, names]) => names.map(name => [name, category] as const)));

/** the category of a name a core or generic file must not write, `undefined` when it may */
export function categoryOf(name: string, file: string): string | undefined
{
    const category = /^ECMAScript\w+$/.test(name) ? 'runtime class' : categories.get(name);
    if (llvmVocabulary.test(file) && (category === 'native type' || name === 'void'))
        return undefined;
    return category;
}

export function sourceFiles(directory = 'src'): string[]
{
    return readdirSync(path.join(root, directory), { withFileTypes: true }).flatMap(entry =>
    {
        const file = `${directory}/${entry.name}`;
        if (entry.isDirectory())
            return file === 'src/test' ? [] : sourceFiles(file);
        return file.endsWith('.ts') && !file.endsWith('.d.ts') && !file.endsWith('.test.ts') ? [file] : [];
    }).sort();
}

export interface Violations
{
    /** `importer -> imported`, with ` [type]` when only types cross */
    imports: Record<string, number>;
    /** `file 'name' (category)` */
    names: Record<string, number>;
}

/** the module a literal names, when it is the specifier of an import or export */
function importOf(node: Node): { typeOnly: boolean } | undefined
{
    const parent = node.parent;
    if (isImportDeclaration(parent))
    {
        const clause = parent.importClause;
        const bindings = clause?.namedBindings as { elements?: readonly { isTypeOnly: boolean }[] } | undefined;
        return {
            typeOnly: !!clause && (clause.phaseModifier === SyntaxKind.TypeKeyword
                || !clause.name && !!bindings?.elements?.length && bindings.elements.every(element => element.isTypeOnly)),
        };
    }
    if (isExportDeclaration(parent))
        return { typeOnly: parent.isTypeOnly };
    if (isCallExpression(parent) && parent.expression.kind === SyntaxKind.ImportKeyword)
        return { typeOnly: false };
    // `import('./x.js').Y` in a type: the literal is the literal type of the node's argument
    if (parent.parent && isImportTypeNode(parent.parent))
        return { typeOnly: true };
    return undefined;
}

/** `typeof x === 'string'` and `case 'string':` of a `switch (typeof x)` name a type of the host, not of the compiled language */
function comparesTypeof(node: Node): boolean
{
    const parent = node.parent;
    if (isBinaryExpression(parent))
        return isTypeOfExpression(parent.left) || isTypeOfExpression(parent.right);
    if (isCaseClause(parent))
    {
        const statement = parent.parent.parent;
        return isSwitchStatement(statement) && isTypeOfExpression(statement.expression);
    }
    return false;
}

export function scan(files = sourceFiles()): Violations
{
    const found: Violations = { imports: {}, names: {} };
    const count = (into: Record<string, number>, key: string) => into[key] = (into[key] ?? 0) + 1;
    const api = new API({ cwd: root });
    try
    {
        const config = path.join(root, 'tsconfig.json');
        const project = api.updateSnapshot({ openProjects: [config] }).getProject(config)!;
        for (const file of files)
        {
            const layer = layerOf(file);
            if (layer !== 'core' && layer !== 'generic')
                continue;
            const sourceFile = project.program.getSourceFile(path.join(root, file));
            if (!sourceFile)
                throw new Error(`${file} is not part of tsconfig.json`);
            const visit = (node: Node): void =>
            {
                if (isStringLiteral(node) || isNoSubstitutionTemplateLiteral(node))
                {
                    const imported = importOf(node);
                    if (imported)
                    {
                        if (layer !== 'core' || !node.text.startsWith('.'))
                            return;
                        const target = path.posix.join(path.posix.dirname(file), node.text).replace(/\.js$/, '.ts');
                        const targetLayer = layerOf(target);
                        if (targetLayer === 'generic' || targetLayer === 'language')
                            count(found.imports, `${file} -> ${target}${imported.typeOnly ? ' [type]' : ''}`);
                        return;
                    }
                    const category = categoryOf(node.text, file);
                    if (category && !comparesTypeof(node))
                        count(found.names, `${file} '${node.text}' (${category})`);
                    return;
                }
                node.forEachChild(visit);
            };
            visit(sourceFile);
        }
    }
    finally
    {
        api.close();
    }
    return found;
}
