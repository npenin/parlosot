/** Where the parts of a type are in memory, and how its values are held: `rustc`'s layout algorithm (`rustc_abi`), for structs and tuples. */
import { bitsOf, type RustType } from './types.js';

/** values a type never has: an enum could use them (the order of the fields depends on it) */
interface Niche { offset: number; size: number; available: bigint }

export interface Layout
{
    size: number;
    align: number;
    /** of a struct or tuple, in the order they are declared */
    offsets: number[];
    /**
     * How a value is held: nothing, one or two scalars (the second one at `second`), or, without it, only in memory.
     */
    scalars?: RustType[];
    second?: number;
    niche?: Niche;
}

const known = new WeakMap<RustType, Layout>();
const alignTo = (offset: number, align: number): number => Math.ceil(offset / align) * align;
/** the alignment of what is `offset` bytes after something aligned to `align` */
export const alignAt = (align: number, offset: number): number => offset ? Math.min(align, offset & -offset) : align;

/** the fields of a struct or tuple, in the order they are declared */
export const fieldTypes = (type: RustType): RustType[] =>
    type.kind === 'tuple' ? type.elements : type.kind === 'struct' ? type.item.fields.map(field => field.type) : [];

export function layoutOf(type: RustType): Layout
{
    let layout = known.get(type);
    if (!layout)
        known.set(type, layout = type.kind === 'tuple' || type.kind === 'struct' ? aggregate(fieldTypes(type).map(layoutOf), type.kind === 'tuple') : scalar(type));
    return layout;
}

function scalar(type: RustType): Layout
{
    if (type.kind === 'unit' || type.kind === 'never')
        return { size: 0, align: 1, offsets: [], scalars: [] };
    const size = Math.max(1, bitsOf(type) / 8 | 0);
    return {
        size, align: size, offsets: [], scalars: [type],
        ...(type.kind === 'bool' ? { niche: { offset: 0, size, available: 254n } } : type.kind === 'char' ? { niche: { offset: 0, size, available: (1n << 32n) - 0x110000n } } : {}),
    };
}

/** `lastStays`: the last field of a tuple could have no fixed size, so it is not moved */
function aggregate(fields: Layout[], lastStays: boolean): Layout
{
    const layout = arrange(fields, lastStays, false);
    // a niche in the middle: at the other end, it may be closer to an edge
    if (!lastStays && layout.niche && fields.length > 1)
    {
        const { offset, size } = layout.niche;
        const after = layout.size - offset - size;
        if (offset && after > 0)
        {
            const other = arrange(fields, lastStays, true);
            if (other.niche!.offset > offset && other.niche!.offset > after)
                return other;
        }
    }
    return layout;
}

const zeros = (value: number): number => Math.log2(value & -value);

function arrange(fields: Layout[], lastStays: boolean, nicheLast: boolean): Layout
{
    const movable = lastStays ? fields.slice(0, -1) : fields;
    const available = (field: Layout): bigint => field.niche?.available ?? 0n;
    const largestAlign = Math.max(1, ...movable.map(field => field.align));
    const largestNiche = movable.reduce((largest, field) => available(field) > largest ? available(field) : largest, 0n);
    const group = (field: Layout): number =>
    {
        const bySize = zeros(Math.max(field.align, field.size));
        return !largestNiche ? bySize : !nicheLast ? Math.min(zeros(largestAlign), bySize) : available(field) === largestNiche ? zeros(field.align) : bySize;
    };
    const inner = (field: Layout): number =>
        !field.niche ? 0 : nicheLast ? -(field.size - field.niche.size - field.niche.offset) : field.niche.offset;
    const order = movable.map((field, index) => ({ field, index }));
    if (fields.length > 1)
        order.sort(({ field: a }, { field: b }) =>
        {
            const niches = available(a) - available(b);
            const [first, second] = [inner(a), inner(b)];
            return group(b) - group(a) || Number(nicheLast ? niches : -niches) || first - second;
        });
    if (lastStays)
        order.push({ field: fields.at(-1)!, index: fields.length - 1 });
    const offsets: number[] = fields.map(() => 0);
    let offset = 0;
    let align = 1;
    let niche: Niche | undefined;
    for (const { field, index } of order)
    {
        offset = offsets[index] = alignTo(offset, field.align);
        align = Math.max(align, field.align);
        if (field.niche && (nicheLast ? available(field) >= (niche?.available ?? 0n) : available(field) > (niche?.available ?? 0n)))
            niche = { ...field.niche, offset: field.niche.offset + offset };
        offset += field.size;
    }
    const size = alignTo(offset, align);
    return { size, align, offsets, ...(niche ? { niche } : {}), ...held(fields, offsets, size, align) };
}

/** a struct that is only a scalar, or two, is held as that */
function held(fields: Layout[], offsets: number[], size: number, align: number): { scalars?: RustType[]; second?: number }
{
    if (!size)
        return { scalars: [] };
    const parts = fields.map((field, index) => ({ field, offset: offsets[index]! })).filter(({ field }) => field.size).sort((a, b) => a.offset - b.offset);
    const [first, second] = parts;
    if (parts.length === 1)
        return first!.offset === 0 && align === first!.field.align && size === first!.field.size && first!.field.scalars
            ? { scalars: first!.field.scalars, ...(first!.field.second === undefined ? {} : { second: first!.field.second }) } : {};
    if (parts.length !== 2 || first!.field.scalars?.length !== 1 || second!.field.scalars?.length !== 1)
        return {};
    const [a, b] = [layoutOf(first!.field.scalars[0]!), layoutOf(second!.field.scalars[0]!)];
    const at = alignTo(a.size, b.align);
    const pairAlign = Math.max(a.align, b.align);
    return first!.offset === 0 && second!.offset === at && align === pairAlign && size === alignTo(at + b.size, pairAlign)
        ? { scalars: [first!.field.scalars[0]!, second!.field.scalars[0]!], second: at } : {};
}

/** values that take no space: nothing is computed, passed or stored for them */
export const isZeroSized = (type: RustType): boolean => layoutOf(type).size === 0;

/** how a value goes to a function, or comes back from it */
export type Passing = 'ignored' | 'direct' | 'pair' | 'integer' | 'indirect';

export function passing(type: RustType, result = false): Passing
{
    const { size, scalars } = layoutOf(type);
    return !size ? 'ignored' : result && size > 16 ? 'indirect' : scalars ? scalars.length === 1 ? 'direct' : 'pair' : size <= 8 ? 'integer' : 'indirect';
}
