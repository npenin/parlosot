/**
 * Decorators Extension
 *
 * `@name(constants)` before a function, class, enum, variable or interface declaration. The extension only parses and
 * attaches them; the extension that owns a decorator registers its handler (`decoratorRegistry(parser).register(...)`).
 */

import type { Extension } from '../core/extension-loader/extension-loader.js';
import { DecoratorPlugin } from '../compiler/plugins/statements/decorator.js';

export { decoratorRegistry, decoratorsOf } from '../compiler/plugins/statements/decorator.js';
export type { DecoratorHandler, DecoratorNode, DecoratedKind } from '../compiler/plugins/statements/decorator.js';

export const DecoratorsExtension: Extension<any> = {
    metadata: {
        name: 'decorators',
        version: '1.0.0',
        description: 'Decorators: @name(constants) before a declaration, handled by the extension that registers them',
    },
    plugins: [new DecoratorPlugin()],
};

export default DecoratorsExtension;
