import { definingStaticClass } from '../../../semantic/plugins/type-inference/_inheritance.js';
import type { ClassType } from '../../../semantic/plugins/type-inference/_types.js';

/**
 * The symbol of the static method `method` reached through `cls`: the one of the class that declares it, which is `Class.name$static`
 * when that plain class declares an instance method of the same name too (`clashSuffix` where the class is emitted).
 */
export function staticMethodSymbol(cls: ClassType<any>, method: string): string
{
    const owner = definingStaticClass(cls, method);
    // (only what the class itself declares counts: an instance method it inherits has a symbol of its own)
    const clashes = owner.native === false && !!owner.ownMethods?.has(method) && !!owner.ownStatics?.has(method);
    return `${owner.name}.${method}${clashes ? '$static' : ''}`;
}
