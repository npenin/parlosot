import assert from 'node:assert';
import vm from 'node:vm';
import { runJavaScript } from './run-javascript.js';

/** the lines Node prints for the same code */
function inNode(body: string): string[]
{
    const lines: string[] = [];
    vm.runInNewContext(`function id(x) { return x; } ${body}`, { console: { log: (...values: unknown[]) => lines.push(values.join(' ')) } });
    return lines;
}

/** checks that the body of a JavaScript function prints what it prints in Node */
export const sameAsNode = (body: string): void => assert.deepStrictEqual(runJavaScript(body), inNode(body));
