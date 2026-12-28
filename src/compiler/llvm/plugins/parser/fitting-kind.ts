import type { LLVMIRType } from '../../../../llvm-adapter/llvm-ir-ast.js';
import { nullType, undefinedType, type Type } from '../../../semantic/plugins/type-inference/_types.js';
import { firstClassKind } from '../../../runtime-classes.js';
import { returnKindOf } from '../statements/closure-types.js';

/** added to the kind of a value that may be absent */
const mayBeAbsent = 16;

/** the kind of value (`fittingValue`, replaced-method-calls.tsn) code compiled for `type` can take from a function the program put in a prototype */
export function fitsOf(type: LLVMIRType, semantic: Type<any> | undefined): number
{
    const kind = returnKindOf(type);
    // (9: a native object without a tag)
    return (kind >= firstClassKind ? 9 : kind) + (!semantic || allowsAbsent(semantic) ? mayBeAbsent : 0);
}

function allowsAbsent(type: Type<any>): boolean
{
    return type.kind === 'union' ? type.members.some(member => allowsAbsent(member as Type<any>)) : type.kind === 'primitive' && (type.name === undefinedType.name || type.name === nullType.name);
}
