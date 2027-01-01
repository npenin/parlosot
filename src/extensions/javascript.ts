import type { Extension } from '../core/extension-loader/extension-loader.js';
import { JavaScriptCodeGenerator } from '../compiler/javascript/code-generator.js';
import { createJavaScriptEmitPlugins } from '../compiler/javascript/plugins/index.js';

export const JavaScriptExtension: Extension<unknown> = {
    metadata: {
        name: 'javascript',
        version: '1.0.0',
        description: 'JavaScript and TypeScript declaration output',
    },
    phases: [
        { name: 'parse', enabled: true },
        { name: 'resolveImport', enabled: true },
        { name: 'emit', enabled: true, imports: 'last' },
    ],
    plugins: [
        new JavaScriptCodeGenerator(),
        ...createJavaScriptEmitPlugins(),
    ],
};
