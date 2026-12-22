import fs from 'node:fs';
import path from 'node:path';
import * as vscode from 'vscode';
import { LanguageClient, TransportKind, type LanguageClientOptions, type ServerOptions } from 'vscode-languageclient/node.js';

// const TYPES = ["keyword", "type", "comment", "string", "number", "function"] as const;
// const legend = new vscode.SemanticTokensLegend([...TYPES]);
// const T = Object.fromEntries(TYPES.map((t, i) => [t, i])) as Record<typeof TYPES[number], number>;

export interface LanguageDescription
{
    errors: string[];
    identifier: RegExp;
    keywords: string[];            // parser.reservedKeywords
    contextualKeywords: string[];  // parser.nonReservedKeywords
    modifiers: string[];           // keys of parser.modifiersByScope's inner maps
    delimiters: { open: string; close: string; type: string, exclusive: boolean }[];
    lineComments: string[];
    blockComments: [string, string][];
    strings: { open: string; close: string; escape?: string }[];
}

// function buildLang(d: LanguageDescription): Lang
// {
//     return {
//         identifier: new RegExp(d.identifier.source, d.identifier.flags.replace(/[gy]/g, "") + "y"),
//         keywords: new Set([...d.keywords, ...d.contextualKeywords, ...d.modifiers]),
//         types: new Set(),
//         lineComments: d.lineComments,
//         blockComments: d.blockComments,
//         strings: d.strings,
//     };
// }

export async function activate(context: vscode.ExtensionContext): Promise<void>
{
    // Packaged (.vsix): the server is bundled next to the client in out/.
    // Development (repo checkout): fall back to the sibling server package.
    const bundled = context.asAbsolutePath(path.join('out', 'server.cjs'));
    const serverModule = fs.existsSync(bundled)
        ? bundled
        : context.asAbsolutePath(path.join('..', 'server', 'dist', 'server.js'));

    const serverOptions: ServerOptions = {
        module: serverModule,
        transport: TransportKind.ipc,
    };

    const debounceMs = vscode.workspace.getConfiguration('compiler').get<number>('debounceMilliseconds');

    const clientOptions: LanguageClientOptions = {
        documentSelector: [
            { scheme: 'file', language: 'compiler' },
        ],
        ...(typeof debounceMs === 'number'
            ? { initializationOptions: { debounceMilliseconds: debounceMs } }
            : {}),
    };

    const client = new LanguageClient(
        'compiler',
        'Parlosot Language Server',
        serverOptions,
        clientOptions,
    );

    await client.start();
    context.subscriptions.push(client);
}

export function deactivate(): void
{
}
