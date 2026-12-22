/** The types of the Rust subset, and the variables inference solves them with. */
import type { SourceSpan } from '../../parser/types.js';
import type { StructItem } from './ast.js';
import type { PathElement } from './symbols.js';

export type RustType =
    | { kind: 'int'; name: string; bits: number; signed: boolean }
    | { kind: 'float'; name: string; bits: 32 | 64 }
    | { kind: 'bool' | 'char' | 'unit' | 'never'; name: string }
    | NamedType
    | TypeVariable
    | TupleType
    | StructType;

export interface TupleType { kind: 'tuple'; readonly name: string; elements: RustType[] }

export interface StructType
{
    kind: 'struct';
    name: string;
    item: StructItem;
    /** where it is declared, for symbols */
    path: PathElement[];
}

/** a type as the program writes it, until the checker finds what its path names */
export interface NamedType
{
    kind: 'path';
    name: string;
    path: string[];
    loc: SourceSpan;
}

/** a type not known yet; a literal's can only become an integer (or a float) */
export interface TypeVariable
{
    kind: 'variable';
    name: string;
    of: 'int' | 'float' | 'any';
    bound?: RustType;
}

const int = (name: string, bits: number, signed: boolean): RustType => ({ kind: 'int', name, bits, signed });

export const boolType: RustType = { kind: 'bool', name: 'bool' };
export const charType: RustType = { kind: 'char', name: 'char' };
export const unitType: RustType = { kind: 'unit', name: '()' };
export const neverType: RustType = { kind: 'never', name: '!' };

/** every type a program can name (the target has 64-bit pointers) */
export const namedTypes = new Map<string, RustType>([
    ...[8, 16, 32, 64, 128].flatMap(bits => [int(`i${bits}`, bits, true), int(`u${bits}`, bits, false)]),
    int('isize', 64, true),
    int('usize', 64, false),
    { kind: 'float', name: 'f32', bits: 32 } as const,
    { kind: 'float', name: 'f64', bits: 64 } as const,
    boolType,
    charType,
].map(type => [type.name, type]));

/** `()` when there are none */
export const tupleType = (elements: RustType[]): RustType => elements.length === 0 ? unitType : {
    kind: 'tuple', elements,
    get name(): string { return `(${elements.map(element => resolve(element).name).join(', ')}${elements.length === 1 ? ',' : ''})`; },
};

/** is there a part of the type nothing says anything about? */
export function isUnknown(type: RustType): boolean
{
    const resolved = resolve(type);
    return resolved.kind === 'variable' ? resolved.of === 'any' : resolved.kind === 'tuple' && resolved.elements.some(isUnknown);
}

/** is using a value a copy (or does the variable it was in have none any more)? */
export const isCopy = (type: RustType): boolean =>
    type.kind === 'tuple' ? type.elements.every(isCopy) : type.kind === 'struct' ? type.item.derives.includes('Copy') : true;

const traits = ['Clone', 'Copy', 'Debug', 'PartialEq', 'Eq', 'PartialOrd', 'Ord', 'Hash', 'Default'];
export const derivable = new Set(traits);
/** what a type has to implement for `derive` to work on a struct with a field of it */
export const implementsTrait = (type: RustType, trait: string): boolean =>
    type.kind === 'tuple' ? type.elements.length <= 12 && type.elements.every(element => implementsTrait(element, trait))
        : type.kind === 'struct' ? type.item.derives.includes(trait)
            : type.kind === 'float' ? !['Eq', 'Ord', 'Hash'].includes(trait) : type.kind !== 'never';

export const i32Type = namedTypes.get('i32')!;
export const f64Type = namedTypes.get('f64')!;

export function variable(of: TypeVariable['of']): TypeVariable
{
    return { kind: 'variable', name: of === 'int' ? '{integer}' : of === 'float' ? '{float}' : '_', of };
}

export function resolve(type: RustType): RustType
{
    while (type.kind === 'variable' && type.bound)
        type = type.bound;
    return type;
}

const mentions = (type: RustType, variable: TypeVariable): boolean =>
{
    const resolved = resolve(type);
    return resolved === variable || resolved.kind === 'tuple' && resolved.elements.some(element => mentions(element, variable));
};

/** makes two types the same, or answers false */
export function unify(left: RustType, right: RustType): boolean
{
    const a = resolve(left);
    const b = resolve(right);
    if (a === b)
        return true;
    if (a.kind === 'variable')
    {
        if (b.kind === 'variable')
        {
            if (a.of === 'any')
                a.bound = b;
            else if (b.of === 'any' || b.of === a.of)
                b.bound = a;
            else
                return false;
            return true;
        }
        if (a.of !== 'any' && a.of !== b.kind)
            return false;
        if (mentions(b, a))
            return false;
        a.bound = b;
        return true;
    }
    if (b.kind === 'variable')
        return unify(b, a);
    if (a.kind === 'tuple' && b.kind === 'tuple')
        return a.elements.length === b.elements.length && a.elements.every((element, index) => unify(element, b.elements[index]!));
    if (a.kind === 'struct' || b.kind === 'struct')
        return a.kind === 'struct' && b.kind === 'struct' && a.item === b.item;
    return a.name === b.name;
}

/** the type once inference is over: a literal nothing constrains is an `i32` or an `f64` */
export function finalType(type: RustType): RustType
{
    const resolved = resolve(type);
    if (resolved.kind === 'tuple')
        return tupleType(resolved.elements.map(finalType));
    if (resolved.kind !== 'variable')
        return resolved;
    return resolved.of === 'int' ? i32Type : resolved.of === 'float' ? f64Type : unitType;
}

export const bitsOf = (type: RustType): number =>
    type.kind === 'int' || type.kind === 'float' ? type.bits : type.kind === 'bool' ? 1 : type.kind === 'char' ? 32 : 0;

/** keeps the bits an integer type has, read with its sign */
export function wrap(value: bigint, bits: number, signed: boolean): bigint
{
    return signed ? BigInt.asIntN(bits, value) : BigInt.asUintN(bits, value);
}
