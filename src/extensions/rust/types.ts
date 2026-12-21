/** The types of the Rust subset, and the variables inference solves them with. */
import type { SourceSpan } from '../../parser/types.js';

export type RustType =
    | { kind: 'int'; name: string; bits: number; signed: boolean }
    | { kind: 'float'; name: string; bits: 32 | 64 }
    | { kind: 'bool' | 'char' | 'unit' | 'never'; name: string }
    | NamedType
    | TypeVariable;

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
        a.bound = b;
        return true;
    }
    if (b.kind === 'variable')
        return unify(b, a);
    return a.name === b.name;
}

/** the type once inference is over: a literal nothing constrains is an `i32` or an `f64` */
export function finalType(type: RustType): RustType
{
    const resolved = resolve(type);
    if (resolved.kind !== 'variable')
        return resolved;
    return resolved.of === 'int' ? i32Type : resolved.of === 'float' ? f64Type : unitType;
}

/** values that take no space: nothing is computed, passed or stored for them */
export const isZeroSized = (type: RustType): boolean => type.kind === 'unit' || type.kind === 'never';

export const bitsOf = (type: RustType): number =>
    type.kind === 'int' || type.kind === 'float' ? type.bits : type.kind === 'bool' ? 1 : type.kind === 'char' ? 32 : 0;

/** keeps the bits an integer type has, read with its sign */
export function wrap(value: bigint, bits: number, signed: boolean): bigint
{
    return signed ? BigInt.asIntN(bits, value) : BigInt.asUintN(bits, value);
}
