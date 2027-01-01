import { SourceMap } from 'node:module';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { StringCursor } from '../parser/parser.js';

describe('JavaScript backend', () =>
{
    it('records exact ranges for consecutive comments', () =>
    {
        const sourceText = '// first\n/* second */\nconst value = 1;';
        const source = new StringCursor(sourceText);
        const tokens: { start: number; end: number; type: string }[] = [];

        source.skipWhitespaceAndComments(tokens);

        assert.deepEqual(tokens.map(token => sourceText.slice(token.start, token.end)), ['// first', '/* second */']);
    });

    it('emits executable JavaScript and declarations for exported functions', () =>
    {
        const repositoryRoot = fileURLToPath(new URL('../..', import.meta.url));
        const sourceDirectory = mkdtempSync(join(repositoryRoot, '.javascript-backend-'));
        const sourcePath = join(sourceDirectory, 'main.ts');
        const outputPath = join(sourceDirectory, 'main.js');

        try
        {
            writeFileSync(sourcePath, `
export function add(left: number, right: number): number {
    return left + right;
}

export async function asyncResult(): Promise<number> {
    return 42;
}

export enum Status {
    Active = 'active',
    Inactive = 'inactive'
}

export enum Count {
    One = 1,
    Two = 2
};

export function templateValue(value: number): string {
    return \`value:\${value}\`;
}

export function quotedValue(): string {
    return 'single';
}

export function nullishValue(value: number | undefined): number {
    return value ?? 5;
}

export function defaultParameter(value: number = 1): number {
    return value;
}

export function identityValue<T>(value: T): T {
    return value;
}

export class ConstructorDefaults {
    /**
     * Stored default.
     */
    value: number;

    /**
     * Accepts an optional initial value.
     */
    constructor(value: number = 1) {
        this.value = value;
    }

    get current(): number {
        return this.value;
    }

    set current(value: number) {
        this.value = value;
    }
}

export class ConstructorProperty {
    constructor(public readonly name: string) {}
}

abstract class AbstractMembers {
    abstract get type(): number;
    abstract run(): void;
}

export function groupedCondition(first: boolean, second: boolean, required: boolean): boolean {
    return (first || second) && required;
}

export function chooseTernary(condition: boolean): number {
    return condition ? 1 : 2;
}

export function arrowIife(): number {
    return (() => 14)();
}

export function optionalFunctionCall(fn: ((value: number) => number) | undefined): number {
    return fn?.(5) ?? 0;
}

class Box<T> {
    /** Stored value. */
    value: T;

    constructor(value: T) {
        this.value = value;
    }

    get(): T {
        return this.value;
    }
}

class PrivateState {
    private state: number = 10;

    private value(): number {
        return this.state;
    }

    read(): number {
        return this.value();
    }
}

class ParameterState {
    constructor(private state: number) {}

    read(): number {
        return this.state;
    }
}

class AccessorState {
    private state: number = 1;

    get current(): number {
        return this.state;
    }

    set current(value: number) {
        this.state = value;
    }
}

class ArrowThis {
    value: number = 13;

    read(): number {
        const getValue = () => this.value;
        return getValue();
    }
}

export function genericClass(): number {
    return new Box<number>(5).get();
}

export function privateMembers(): number {
    return new PrivateState().read();
}

export function parameterProperty(): number {
    return new ParameterState(11).read();
}

export function accessors(): number {
    const state = new AccessorState();
    state.current = 12;
    return state.current;
}

export function arrowThis(): number {
    return new ArrowThis().read();
}

export interface Point {
    x: number;
    y: number;
}

export type PointAlias = Point;

type Internal = number;
export type { Internal };

export function sumPoint(point: Point): number {
    // Sum both coordinates.
    return point.x + point.y;
}

export function sumFirstThree(): number {
    let total = 0;
    for (let i = 0; i < 3; i = i + 1) {
        total = total + i;
    }
    return total;
}

export function doWhileCount(): number {
    let total = 0;
    do {
        total = total + 1;
    } while (total < 2);
    return total;
}

export function indexedPostfix(): number {
    const values = [10, 20];
    let index = 0;
    const first = values[index++];
    return first + index;
}

function identity<T>(value: T): T {
    return value;
}

export function tryFinally(): number {
    let total = 0;
    try {
        total = identity<number>(1);
    } finally {
        total = total + 1;
    }
    return total;
}

export function catchesThrow(): number {
    try {
        throw new Error('expected');
    } catch {
        return 1;
    }
}

export function choose(value: number): number {
    switch (value) {
        case 1:
            return 7;
        default:
            return 0;
    }
}

export const answer: number = add(19, 23);

export function nonDecimal(): number {
    return 0x20 + 0b101;
}
`);

            const result = spawnSync(process.execPath, [
                join(repositoryRoot, 'dist/cli.js'),
                sourcePath,
                '-t',
                'compiler/javascript',
                '-p',
                'full',
                '-o',
                outputPath,
            ], { cwd: repositoryRoot, encoding: 'utf8' });

            assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
            const javascript = readFileSync(outputPath, 'utf8');
            const javascriptMap = JSON.parse(readFileSync(`${outputPath}.map`, 'utf8'));
            assert.match(javascript, /\/\/# sourceMappingURL=main\.js\.map/);
            assert.equal(javascriptMap.version, 3);
            assert.equal(javascriptMap.file, 'main.js');
            assert.deepEqual(javascriptMap.sources, ['main.ts']);
            assert.ok(javascriptMap.mappings);
            const firstJavaScriptMapping = new SourceMap(javascriptMap).findEntry(0, 0);
            assert.ok('originalSource' in firstJavaScriptMapping);
            assert.equal(firstJavaScriptMapping.originalSource, 'main.ts');
            assert.equal(firstJavaScriptMapping.originalLine, 1);
            assert.match(javascript, /export function add\(left, right\)/);
            assert.match(javascript, /async function asyncResult/);
            assert.match(javascript, /return 'single';/);
            assert.match(javascript, /return value \?\? 5;/);
            assert.match(javascript, /return left \+ right;/);
            assert.match(javascript, /return condition \? 1 : 2;/);
            assert.match(javascript, /Status\["Active"\] = "active";/);
            assert.doesNotMatch(javascript, /Status\[Status\["Active"\]/);
            assert.match(javascript, /Count\[Count\["One"\] = 1\] = "One";/);
            assert.match(javascript, /\n;\n/);
            assert.match(javascript, /"value:" \+ value/);
            assert.match(javascript, /class Box \{/);
            assert.match(javascript, /class AbstractMembers \{\n\}/);
            assert.doesNotMatch(javascript, /abstract get type|abstract run|get type\(\) \{\}|run\(\) \{\}/);
            assert.match(javascript, /\/\*\* Stored value\. \*\/\n    value;/);
            assert.match(javascript, /    \/\/ Sum both coordinates\.\n    return point\.x \+ point\.y;/);
            assert.match(javascript, /export function sumPoint\(point\)/);
            assert.match(javascript, /for \(let i = 0; \(i < 3\); \(i = \(i \+ 1\)\)\)/);
            assert.match(javascript, /do \{/);
            assert.match(javascript, /values\[index\+\+\]/);
            assert.match(javascript, /try \{/);
            assert.match(javascript, /throw new Error/);
            assert.match(javascript, /switch \(value\)/);
            assert.doesNotMatch(javascript, /identity<number>/);
            assert.doesNotMatch(javascript, /interface Point|type PointAlias/);
            assert.doesNotMatch(javascript, /export \{ Internal/);
            assert.match(javascript, /export const answer = add\(19, 23\);/);
            const declarations = readFileSync(outputPath.replace(/\.js$/, '.d.ts'), 'utf8');
            const declarationMap = JSON.parse(readFileSync(`${outputPath.replace(/\.js$/, '.d.ts')}.map`, 'utf8'));
            assert.match(declarations, /\/\/# sourceMappingURL=main\.d\.ts\.map/);
            assert.equal(declarationMap.version, 3);
            assert.equal(declarationMap.file, 'main.d.ts');
            assert.deepEqual(declarationMap.sources, ['main.ts']);
            assert.ok(declarationMap.mappings);
            const firstDeclarationMapping = new SourceMap(declarationMap).findEntry(0, 0);
            assert.ok('originalSource' in firstDeclarationMapping);
            assert.equal(firstDeclarationMapping.originalSource, 'main.ts');
            assert.equal(firstDeclarationMapping.originalLine, 1);
            assert.match(declarations, /export declare function add\(left: number, right: number\): number;/);
            assert.match(declarations, /export interface Point/);
            assert.match(declarations, /export type PointAlias = Point;/);
            assert.match(declarations, /export type \{ Internal \};/);
            assert.match(declarations, /export declare function sumPoint\(point: Point\): number;/);
            assert.match(declarations, /export declare const answer: number;/);
            assert.match(declarations, /export declare function defaultParameter\(value\?: number\): number;/);
            assert.match(declarations, /export declare function identityValue<T>\(value: T\): T;/);
            assert.match(declarations, /export declare class ConstructorDefaults \{\n    \/\*\*\n     \* Stored default\.\n     \*\/\n    value: number;\n    \/\*\*\n     \* Accepts an optional initial value\.\n     \*\/\n    constructor\(value\?: number\);\n    get current\(\): number;\n    set current\(value: number\);\n\}/);
            assert.match(declarations, /export declare class ConstructorProperty \{\n    readonly name: string;\n    constructor\(name: string\);\n\}/);

            const runtime = spawnSync(process.execPath, [
                '--input-type=module',
                '-e',
                `import(${JSON.stringify(outputPath)}).then(async module => { if (module.add(2, 3) !== 5 || await module.asyncResult() !== 42 || module.Status.Active !== 'active' || module.Status.active !== undefined || module.Count[1] !== 'One' || module.Count[2] !== 'Two' || module.templateValue(3) !== 'value:3' || module.quotedValue() !== 'single' || module.nullishValue(undefined) !== 5 || module.nullishValue(4) !== 4 || module.defaultParameter() !== 1 || module.defaultParameter(5) !== 5 || module.identityValue('ok') !== 'ok' || new module.ConstructorDefaults().current !== 1 || new module.ConstructorProperty('test').name !== 'test' || module.groupedCondition(true, false, false) !== false || module.groupedCondition(false, true, true) !== true || module.chooseTernary(true) !== 1 || module.chooseTernary(false) !== 2 || module.arrowIife() !== 14 || module.optionalFunctionCall(undefined) !== 0 || module.optionalFunctionCall(value => value + 1) !== 6 || module.genericClass() !== 5 || module.privateMembers() !== 10 || module.parameterProperty() !== 11 || module.accessors() !== 12 || module.arrowThis() !== 13 || module.sumPoint({ x: 2, y: 3 }) !== 5 || module.sumFirstThree() !== 3 || module.doWhileCount() !== 2 || module.indexedPostfix() !== 11 || module.tryFinally() !== 2 || module.catchesThrow() !== 1 || module.choose(1) !== 7 || module.choose(2) !== 0 || module.answer !== 42 || module.nonDecimal() !== 37) process.exit(1); })`,
            ], { cwd: repositoryRoot, encoding: 'utf8' });
            assert.equal(runtime.status, 0, `${runtime.stdout}\n${runtime.stderr}`);
        }
        finally
        {
            rmSync(sourceDirectory, { recursive: true, force: true });
        }
    });

    it('emits imported modules alongside the entry module', () =>
    {
        const repositoryRoot = fileURLToPath(new URL('../..', import.meta.url));
        const sourceDirectory = mkdtempSync(join(repositoryRoot, '.javascript-backend-'));
        const sourcePath = join(sourceDirectory, 'main.ts');
        const outputPath = join(sourceDirectory, 'main.mjs');

        try
        {
            writeFileSync(join(sourceDirectory, 'math.ts'), `
export function add(left: number, right: number): number {
    return left + right;
}
`);
            writeFileSync(join(sourceDirectory, 'barrel.ts'), `
export * from './math.js';
`);
            writeFileSync(sourcePath, `
import { add } from './barrel.js';
export const answer: number = add(20, 22);
export {} from './math.js';
// Keep a trailing comment.
`);

            const result = spawnSync(process.execPath, [
                join(repositoryRoot, 'dist/cli.js'),
                sourcePath,
                '-t',
                'compiler/javascript',
                '-p',
                'full',
                '-o',
                outputPath,
            ], { cwd: repositoryRoot, encoding: 'utf8' });

            assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
            assert.ok(existsSync(join(sourceDirectory, 'math.js')), `${result.stdout}\n${result.stderr}`);
            assert.ok(existsSync(join(sourceDirectory, 'barrel.js')), `${result.stdout}\n${result.stderr}`);
            assert.ok(existsSync(join(sourceDirectory, 'math.js.map')), `${result.stdout}\n${result.stderr}`);
            assert.ok(existsSync(join(sourceDirectory, 'math.d.ts.map')), `${result.stdout}\n${result.stderr}`);
            assert.match(readFileSync(join(sourceDirectory, 'barrel.js'), 'utf8'), /export \* from '\.\/math\.js';/);
            assert.match(readFileSync(outputPath, 'utf8'), /import \{ add \} from '\.\/barrel\.js';/);
            assert.match(readFileSync(outputPath, 'utf8'), /export \{\} from '\.\/math\.js';/);
            assert.match(readFileSync(outputPath, 'utf8'), /\/\/ Keep a trailing comment\.\n\/\/# sourceMappingURL=/);
            assert.match(readFileSync(join(sourceDirectory, 'main.d.ts'), 'utf8'), /export \{\} from '\.\/math\.js';/);
            assert.match(readFileSync(join(sourceDirectory, 'math.js'), 'utf8'), /export function add/);
            assert.match(readFileSync(join(sourceDirectory, 'math.d.ts'), 'utf8'), /^export declare function add\(left: number, right: number\): number;/);
            assert.match(readFileSync(join(sourceDirectory, 'math.d.ts'), 'utf8'), /\/\/# sourceMappingURL=math\.d\.ts\.map/);
            assert.doesNotMatch(readFileSync(join(sourceDirectory, 'main.d.ts'), 'utf8'), /from '\.\/barrel\.js'/);
            const runtime = spawnSync(process.execPath, [
                '--input-type=module',
                '-e',
                `import(${JSON.stringify(outputPath)}).then(module => { if (module.answer !== 42) process.exit(1); })`,
            ], { cwd: repositoryRoot, encoding: 'utf8' });
            assert.equal(runtime.status, 0, `${runtime.stdout}\n${runtime.stderr}`);
            assert.ok(existsSync(join(sourceDirectory, 'main.d.ts')));
        }
        finally
        {
            rmSync(sourceDirectory, { recursive: true, force: true });
        }
    });

    it('keeps package imports external and parses async arrows with a bare parameter', () =>
    {
        const repositoryRoot = fileURLToPath(new URL('../..', import.meta.url));
        const sourceDirectory = mkdtempSync(join(repositoryRoot, '.javascript-backend-'));
        const sourcePath = join(sourceDirectory, 'main.tsn');
        const outputPath = join(sourceDirectory, 'main.mjs');

        try
        {
            // packages the JavaScript runtime resolves, never compiled: a plain one, a subpath and a scoped one
            const packages: Record<string, Record<string, string>> = {
                'plain-pkg': { 'package.json': '{ "name": "plain-pkg", "type": "module", "main": "index.js" }', 'index.js': 'export default { base: 40 };' },
                'sub-pkg': { 'package.json': '{ "name": "sub-pkg", "type": "module" }', 'extra.js': 'export function one() { return 1; }' },
                '@scope/pkg': { 'package.json': '{ "name": "@scope/pkg", "type": "module", "main": "index.js" }', 'index.js': 'export const one = 1;' },
            };
            for (const [name, files] of Object.entries(packages))
            {
                const directory = join(sourceDirectory, 'node_modules', name);
                mkdirSync(directory, { recursive: true });
                for (const [file, content] of Object.entries(files))
                    writeFileSync(join(directory, file), content);
            }
            writeFileSync(sourcePath, `
import plain from 'plain-pkg';
import { one } from 'sub-pkg/extra.js';
import { one as scopedOne } from '@scope/pkg';

const run = (callback: (value: number) => Promise<number>) => callback(1);

export async function answer(): Promise<number>
{
    const doubled = await run(async value => value * 2);
    return plain.base + doubled - one() + scopedOne - 1;
}
`);

            const result = spawnSync(process.execPath, [
                join(repositoryRoot, 'dist/cli.js'),
                sourcePath,
                '-t',
                'compiler/javascript',
                '-p',
                'full',
                '-o',
                outputPath,
            ], { cwd: repositoryRoot, encoding: 'utf8' });

            assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
            const emitted = readFileSync(outputPath, 'utf8');
            assert.match(emitted, /import plain from 'plain-pkg';/);
            assert.match(emitted, /import \{ one \} from 'sub-pkg\/extra\.js';/);
            assert.match(emitted, /import \{ one as scopedOne \} from '@scope\/pkg';/);
            assert.match(emitted, /async \(?value\)? =>/);
            const runtime = spawnSync(process.execPath, [
                '--input-type=module',
                '-e',
                `import(${JSON.stringify(outputPath)}).then(async module => { if (await module.answer() !== 41) process.exit(1); })`,
            ], { cwd: repositoryRoot, encoding: 'utf8' });
            assert.equal(runtime.status, 0, `${runtime.stdout}\n${runtime.stderr}`);
        }
        finally
        {
            rmSync(sourceDirectory, { recursive: true, force: true });
        }
    });

    it('runs the emitted compiler on a source program', () =>
    {
        const repositoryRoot = fileURLToPath(new URL('../..', import.meta.url));
        const outputDirectory = mkdtempSync(join(repositoryRoot, '.javascript-backend-selfhost-'));
        const cliPath = join(outputDirectory, 'cli.js');
        const llvmPath = join(outputDirectory, 'hello.ll');

        try
        {
            const build = spawnSync(process.execPath, [
                join(repositoryRoot, 'dist/cli.js'),
                join(repositoryRoot, 'src/cli.ts'),
                '-t',
                'compiler/javascript',
                '-p',
                'full',
                '-o',
                cliPath,
            ], { cwd: repositoryRoot, encoding: 'utf8' });
            assert.equal(build.status, 0, `${build.stdout}\n${build.stderr}`);
            assert.match(
                readFileSync(join(outputDirectory, 'shared/source-root.d.ts'), 'utf8'),
                /\/\*\* the runtime source directory, with a trailing `\/` \*\/\nexport declare function runtimeDirectory/,
            );
            assert.match(
                readFileSync(join(outputDirectory, 'core/extension-loader/extension-loader-node.js'), 'utf8'),
                /await import\(resolvedPath\)/,
            );
            assert.equal(
                readFileSync(join(outputDirectory, 'cli.d.ts'), 'utf8'),
                readFileSync(join(repositoryRoot, 'dist/cli.d.ts'), 'utf8'),
                'self-transpiled cli.d.ts should match the TypeScript output byte-for-byte',
            );
            assert.equal(
                readFileSync(join(outputDirectory, 'cli.d.ts.map'), 'utf8'),
                readFileSync(join(repositoryRoot, 'dist/cli.d.ts.map'), 'utf8'),
                'self-transpiled cli.d.ts.map should match the TypeScript output byte-for-byte',
            );
            assert.equal(
                readFileSync(join(outputDirectory, 'compiler/types.js'), 'utf8'),
                readFileSync(join(repositoryRoot, 'dist/compiler/types.js'), 'utf8'),
                'self-transpiled compiler/types.js should match the TypeScript output byte-for-byte',
            );
            assert.equal(
                readFileSync(join(outputDirectory, 'compiler/types.d.ts'), 'utf8'),
                readFileSync(join(repositoryRoot, 'dist/compiler/types.d.ts'), 'utf8'),
                'self-transpiled compiler/types.d.ts should match the TypeScript output byte-for-byte',
            );
            assert.equal(
                readFileSync(join(outputDirectory, 'compiler/types.js.map'), 'utf8'),
                readFileSync(join(repositoryRoot, 'dist/compiler/types.js.map'), 'utf8'),
                'self-transpiled compiler/types.js.map should match the TypeScript output byte-for-byte',
            );
            assert.equal(
                readFileSync(join(outputDirectory, 'compiler/types.d.ts.map'), 'utf8'),
                readFileSync(join(repositoryRoot, 'dist/compiler/types.d.ts.map'), 'utf8'),
                'self-transpiled compiler/types.d.ts.map should match the TypeScript output byte-for-byte',
            );

            // the emitted compiler loads its extensions as `compiler/…`: without a package of its own,
            // that name is the repository's, and half of the compiler would come from `dist/`
            const manifest = JSON.parse(readFileSync(join(repositoryRoot, 'package.json'), 'utf8')) as { name: string; exports: { [name: string]: string } };
            writeFileSync(join(outputDirectory, 'package.json'), JSON.stringify({
                name: manifest.name,
                type: 'module',
                exports: Object.fromEntries(Object.entries(manifest.exports).map(([name, target]) => [name, target.replace('./dist/', './')])),
            }));

            const compile = spawnSync(process.execPath, [
                cliPath,
                join(repositoryRoot, 'examples/hello-world.tsn'),
                '-t',
                'compiler/llvm',
                '-p',
                'full',
                '-o',
                llvmPath,
            ], { cwd: outputDirectory, encoding: 'utf8' });
            assert.equal(compile.status, 0, `${compile.stdout}\n${compile.stderr}`);
            assert.match(readFileSync(llvmPath, 'utf8'), /define i32 @main/);
        }
        finally
        {
            rmSync(outputDirectory, { recursive: true, force: true });
        }
    });
});
