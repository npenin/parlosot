/** What `get x(): T` and `set x(value: T)` declare in an interface: the property `x`, read-only without a setter. */
import type { ClassAccessor, InterfacePropertyDeclaration } from '../../../parser/statements/index.js';
import type { Type } from '../../semantic/plugins/type-inference/_types.js';

/** the properties that the accessors of an interface stand for, one for a getter and a setter of the same name */
export function accessorProperties<TNative>(accessors: ClassAccessor<Type<TNative>>[]): InterfacePropertyDeclaration<Type<TNative>>[]
{
    const names = [...new Set(accessors.map(accessor => accessor.name))];
    return names.flatMap(name =>
    {
        const own = accessors.filter(accessor => accessor.name === name);
        const getter = own.find(accessor => accessor.kind === 'get'), setter = own.find(accessor => accessor.kind === 'set');
        // (a setter alone says the type in its parameter)
        const type = getter?.type ?? setter?.parameters?.[0]?.declaredType as Type<TNative> | undefined;
        return type ? [{ statementKind: 'interface-property', name, type, optional: false, readonly: !setter, loc: own[0]!.loc }] : [];
    });
}
