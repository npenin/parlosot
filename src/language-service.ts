import { dirname } from "node:path";
import { type CompilationOptions } from "./compiler/index.js";
import { DynamicExtensionLoader } from "./core/extension-loader/extension-loader-node.js";
import { Parser, StringCursor, type ParseContext } from "./parser/parser.js";
import { DefaultPipelineContext, PipelineRunner } from "./pipeline/index.js";
import { OperatorRegistry } from "./shared/operator-registry.js";

// export type TokenType = 'keyword' | 'type' | 'comment' | 'method' | 'string' | 'number' | 'function' | 'variable' | 'operator' | 'property' | 'class' | 'parameter' | 'constant';

export { TokenType, type Modifier } from './shared/token-type.js';
import { TokenType } from './shared/token-type.js';

export interface AnalysisResult
{
  diagnostics: { start: number, end: number, severity: 'error' | 'warning' | 'info', message: string }[];
  tokens: ({ start: number, end: number, type: keyof typeof TokenType; modifiers?: string[] })[];
}

export interface LanguageService
{
  describe(): LanguageDescription;                       // from the previous messages
  analyze(fileName: string, text: string): Promise<AnalysisResult>;
  // later: hover(file, offset), definition(file, offset), completions(file, offset)
}

export interface LanguageDescription
{
  errors: string[];
  identifier: { source: string; flags: string };
  keywords: string[];            // parser.reservedKeywords
  contextualKeywords: string[];  // parser.nonReservedKeywords
  modifiers: string[];           // keys of parser.modifiersByScope's inner maps
  delimiters: { open: string; close: string; exclusive: boolean }[];
  lineComments: string[];
  blockComments: [string, string][];
  strings: { open: string; close: string; escape?: string }[];
}

export async function createLanguageService(configPath: string): Promise<LanguageService>
{
  const baseDir = dirname(configPath);

  const create = async () =>
  {
    // console.log(configPath);
    const loader = new DynamicExtensionLoader<string>(baseDir);
    const loadResults = await loader.loadFromConfig(configPath);

    const options = {
      target: null,
      optimize: false,
      debug: false,
      loader,
      operators: new OperatorRegistry('='),
      isScript: true,
      entryPoint: 'main',
      phases: ['parse'],
      source: 'internalmemory',
      compiledModules: new Map(),
      ...loader.options,                      // `compiler` section of the config wins over defaults
    } as CompilationOptions<string>;
    const parser = new Parser(options);
    loader.registerPlugin(parser);

    loader.initializeOptions(options);
    return { loader, options, loadErrors: loadResults.filter(r => !r.success).map(r => r.error!) };
  };

  const first = await create();
  const parser = first.loader.getPlugins('parse').roots.values().find(x => true) as Parser<any> | undefined;
  if (!parser)
    throw new Error('No parser plugin found in the loaded extensions');
  parser.initialize();
  const registry = first.loader.getPlugins('parse');
  console.error('[ls] extensions   ', first.loader.getExtensions().map(e => e.metadata?.name));
  console.error('[ls] load errors  ', first.loadErrors);
  console.error('[ls] registry     ', 'plugins:', registry.plugins.size, 'roots:', registry.roots.size);
  console.error('[ls] parser.plugins', parser.plugins.size);
  console.error('[ls] keywords     ', parser.reservedKeywords.size, '→ after initialize:', parser.initialize(), parser.reservedKeywords.size);

  const description: LanguageDescription = {
    errors: first.loadErrors,
    keywords: [...parser.reservedKeywords],
    identifier: parser.identifier ? { source: parser.identifier.source, flags: parser.identifier.flags } : { source: '', flags: '' },
    contextualKeywords: [...parser.nonReservedKeywords],
    modifiers: [...new Set([...parser.modifiersByScope.values()].flatMap(m => [...m.keys()]))],
    delimiters: [...parser.delimiterPairs]
      .filter(([, d]) => d.type !== 'string')
      .map(([open, d]) => ({ open, close: d.end, exclusive: d.exclusive })),
    strings: [...parser.delimiterPairs]
      .filter(([, d]) => d.type === 'string')
      .map(([open, d]) => ({ open, close: d.end })),
    lineComments: [...parser.commentTokens.line],
    blockComments: [...parser.commentTokens.block]
  };

  return {
    describe: () => description,

    async analyze(fileName: string, text: string): Promise<AnalysisResult>
    {
      try
      {
        const { options } = await create();             // fresh plugin instances: no leaked parser state
        const context = new DefaultPipelineContext('parse');
        options.compiledModules!.set(fileName, context);
        // const context = parser.createContext(null as any, loader, options);
        const result = new PipelineRunner({ ...options, source: fileName })
          .run(new StringCursor(text, fileName), context);

        const diagnostics = result.diagnostics.map(d =>
        {
          const start = d.span?.start.offset ?? 0;
          return {
            start,
            end: d.span?.end.offset ?? start,
            message: d.code ? `${d.code}: ${d.message}` : d.message,
            severity: d.level,                          // 'error' | 'warning'
          };
        });

        const parse = (result.executedPhases.parse ?? context.executedPhases.parse) as ParseContext | undefined;
        const tokens = parse?.tokens ?? [];   // see below
        console.log(parse?.tokens);
        return { diagnostics, tokens };
      }
      catch (e)
      {
        const detail = e instanceof Error ? (e.stack ?? e.message) : String(e);
        console.error('[ls] analyze failed:', detail);
        return { diagnostics: [{ start: 0, end: 0, severity: 'error', message: `Internal error: ${e instanceof Error ? e.message : e}` }], tokens: [] };
      }
    },
  }
}