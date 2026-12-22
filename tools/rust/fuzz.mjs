/**
 * Compares the object files this compiler and `rustc` write for random programs of the Rust subset.
 *
 *     node tools/rust/fuzz.mjs [count] [first seed]
 *
 * Needs a build, `rustc` and an `llc` of the same LLVM version, on an Apple silicon Mac. Programs that differ are kept.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { assemble, compileRust, findToolchain } from '../../dist/extensions/rust/index.js';

const [count = 100, first = 1] = process.argv.slice(2).map(Number);
const integers = ['i8', 'i16', 'i32', 'i64', 'i128', 'isize', 'u8', 'u16', 'u32', 'u64', 'u128', 'usize'];
const floats = ['f32', 'f64'];
const bits = type => type.endsWith('size') ? 64 : Number(type.slice(1));

function generator(seed)
{
    let state = seed * 2654435761 >>> 0 || 1;
    const random = limit => { state ^= state << 13; state >>>= 0; state ^= state >>> 17; state ^= state << 5; state >>>= 0; return state % limit; };
    const pick = list => list[random(list.length)];
    const chance = percent => random(100) < percent;
    /** structs (in a module of their own) and tuples, each with its fields: `{ type, fields: [{ name, type }] }` */
    const aggregates = [];
    const partsOf = type => aggregates.find(aggregate => aggregate.type === type);
    const anyType = () => aggregates.length && chance(30) ? pick(aggregates).type : scalarType();
    const scalarType = () => pick([...integers, ...integers, 'bool', 'bool', 'i32', 'i32', 'char', ...floats]);
    const functions = [];
    /** `static` items, in modules; the mutable ones are used in `unsafe` blocks */
    const statics = [];
    const pathTo = item => `crate::${item.module}::${item.name}`;
    const owned = new Set();
    let scope, names, loops, returns, depth;

    /** a value of a struct or tuple from values of its fields */
    const construct = ({ type, fields, form }, value) =>
    {
        if (form !== 'named')
            return `${form ? type : ''}(${fields.map(field => value(field.type)).join(', ')}${!form && fields.length === 1 ? ',' : ''})`;
        const known = scope?.filter(variable => variable.type === type) ?? [];
        // (in any order; some fields can come from another value)
        const own = fields.map(field => [random(1000), `${field.name}: ${value(field.type)}`]).sort((a, b) => a[0] - b[0]).map(([, text]) => text);
        return known.length && own.length && chance(30) ? `(${type} { ${[...own.slice(1), `..${pick(known).name}`].join(', ')} })` : `(${type} { ${own.join(', ')} })`;
    };
    const literal = type =>
    {
        const parts = partsOf(type);
        if (parts) return construct(parts, literal);
        if (type === 'bool') return pick(['true', 'false']);
        if (type === 'char') return pick(["'a'", "'Z'", "'\\n'", "'é'", "'\\u{1F600}'"]);
        if (floats.includes(type)) return pick(['0.0', '1.0', '2.5', '0.1', '1e10', '3.14159', '1e-5']) + (chance(30) ? `_${type}` : '');
        const size = BigInt(bits(type)) - (type[0] === 'i' ? 1n : 0n);
        const value = pick([0n, 1n, 2n, 3n, 7n, BigInt(random(100)), (1n << size) - 1n, 1n << BigInt(random(Number(size)))]);
        const text = chance(15) ? `0x${value.toString(16)}` : String(value);
        return (type[0] === 'i' && chance(15) ? `(-${text}${chance(50) ? type : ''})` : text + (chance(40) ? type : ''));
    };
    const variables = (type, mutable) => scope.filter(variable => variable.type === type && (!mutable || variable.mutable));
    const expression = (type, level) =>
    {
        const known = variables(type);
        if (level <= 0 || chance(15))
            return known.length && chance(80) ? pick(known).name : literal(type);
        const shared = statics.filter(item => item.type === type);
        if (shared.length && chance(12))
        {
            const item = pick(shared);
            return item.mutable ? `(unsafe { ${pathTo(item)} })` : pathTo(item);
        }
        const sub = wanted => expression(wanted, level - 1);
        const inside = scope.flatMap(variable => places(variable.name, variable.type)).filter(place => place.type === type);
        if (inside.length && chance(25))
            return pick(inside).name;
        const choices = [() => sub(type), () => `(${sub(type)})`];
        const callable = functions.filter(candidate => candidate.result === type);
        if (callable.length)
            choices.push(() => { const called = pick(callable); const args = called.parameters.map(sub);
                return called.owner ? chance(60) ? `(${args[0]}).${called.name}(${args.slice(1).join(', ')})` : `${called.owner}::${called.name}(${args.join(', ')})` : `${pathTo(called)}(${args.join(', ')})`; });
        choices.push(() => `(if ${sub('bool')} { ${sub(type)} } else { ${sub(type)} })`);
        choices.push(() => `({ ${block(level - 1, 1)} ${sub(type)} })`);
        const parts = partsOf(type);
        if (parts)
        {
            for (let i = 0; i < 3; i++)
                choices.push(() => construct(parts, sub));
            return pick(choices)();
        }
        const holders = aggregates.filter(aggregate => aggregate.fields.some(field => field.type === type));
        if (holders.length)
            choices.push(() => { const holder = pick(holders); return `(${typed(holder.type, level - 1)}.${pick(holder.fields.filter(field => field.type === type)).name})`; });
        if (type === 'bool')
        {
            const compared = scalarType();
            for (let i = 0; i < 4; i++)
                choices.push(() => `(${typed(compared, level - 1)} ${pick(['==', '!=', '<', '<=', '>', '>='])} ${sub(compared)})`,
                    () => `(${sub('bool')} ${pick(['&&', '||'])} ${sub('bool')})`, () => `!${sub('bool')}`);
            choices.push(() => `(${sub('bool')} ${pick(['&', '|', '^'])} ${sub('bool')})`);
        }
        else if (integers.includes(type))
        {
            for (let i = 0; i < 4; i++)
                choices.push(() => `(${typed(type, level - 1)} ${pick(['+', '-', '*', '/', '%', '&', '|', '^'])} ${sub(type)})`);
            choices.push(() => { const by = pick(integers); return `(${typed(type, level - 1)} ${pick(['<<', '>>'])} ${typed(by, level - 1)})`; },
                () => { const from = pick([...integers, ...floats, 'bool', 'char']); return `(${typed(from, level - 1)} as ${type})`; }, () => `!${typed(type, level - 1)}`);
            if (type[0] === 'i')
                choices.push(() => `(-${typed(type, level - 1)})`);
        }
        else if (floats.includes(type))
            choices.push(() => `(${typed(type, level - 1)} ${pick(['+', '-', '*', '/', '%'])} ${sub(type)})`, () => `(-${typed(type, level - 1)})`,
                () => `(${typed(pick([...integers, ...floats]), level - 1)} as ${type})`);
        else
            choices.push(() => `(${typed('u8', level - 1)} as char)`);
        return pick(choices)();
    };
    /** the fields of a variable, and theirs */
    const places = (name, type) => (partsOf(type)?.fields ?? []).flatMap(field =>
        [{ name: `${name}.${field.name}`, type: field.type }, ...places(`${name}.${field.name}`, field.type)]);
    /** an expression whose type does not depend on what is around it */
    const typed = (type, level) =>
    {
        const known = variables(type);
        if (known.length && chance(50)) return pick(known).name;
        if (partsOf(type)) return `({ let v: ${type} = ${expression(type, level)}; v })`;
        if (type === 'bool' || type === 'char') return expression(type, level);
        return `crate::id_${type}(${expression(type, level)})`;
    };
    const assignments = type => partsOf(type) ? ['='] : type === 'bool' ? ['=', '&=', '|=', '^='] : type === 'char' ? ['='] : floats.includes(type) ? ['=', '+=', '-=', '*=', '/=', '%=']
        : ['=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<=', '>>='];
    const statement = level =>
    {
        const type = anyType();
        const target = [...variables(type, true), ...scope.filter(variable => variable.mutable).flatMap(variable => places(variable.name, variable.type)).filter(place => place.type === type)];
        const choices = [
            () => { const value = expression(type, 2), mutable = chance(50), name = chance(15) && scope.some(variable => variable.name !== 'self') ? pick(scope.filter(variable => variable.name !== 'self')).name : `v${names++}`;
                scope = [...scope.filter(variable => variable.name !== name), { name, type, mutable }]; return `let ${mutable ? 'mut ' : ''}${name}: ${type} = ${value};`; },
            () => `${typed(type, 2)};`,
            () => `if ${expression('bool', 2)} { ${block(level - 1)} }${chance(50) ? ` else { ${block(level - 1)} }` : chance(20) ? ` else if ${expression('bool', 1)} { ${block(level - 1)} }` : ''}`,
        ];
        const shared = statics.filter(item => item.mutable).flatMap(item => [item, ...places(item.name, item.type).map(place => ({ ...place, module: item.module }))]).filter(item => item.type === type);
        const taken = partsOf(type);
        if (taken)
            choices.push(() =>
            {
                const value = expression(type, 2);
                const added = [];
                const patterns = taken.fields.map(field =>
                {
                    if (chance(20)) return taken.form === 'named' ? `${field.name}: _` : '_';
                    const variable = { name: `v${names++}`, type: field.type, mutable: chance(40) };
                    added.push(variable);
                    return `${taken.form === 'named' ? `${field.name}: ` : ''}${variable.mutable ? 'mut ' : ''}${variable.name}`;
                });
                if (patterns.length > 1 && chance(20)) { patterns.splice(1, patterns.length - 1, '..'); added.splice(chance(100) && !patterns[0].endsWith('_') ? 1 : 0); }
                scope = [...scope, ...added];
                return `let ${taken.form === 'named' ? `${type} { ${patterns.join(', ')} }` : `${taken.form ? type : ''}(${patterns.join(', ')}${!taken.form && patterns.length === 1 ? ',' : ''})`} = ${value};`;
            });
        if (shared.length)
            choices.push(() => { const value = expression(type, 2); return `unsafe { ${pathTo(pick(shared))} ${pick(assignments(type))} ${value}; }`; });
        if (target.length)
            for (let i = 0; i < 3; i++)
                choices.push(() => { const { name } = pick(target); return `${name} ${pick(assignments(type))} ${expression(type, 2)};`; });
        if (level > 0)
            choices.push(() => { const condition = outOfLoops(() => expression('bool', 2)); return inLoop(() => `while ${condition} { ${block(level - 1)} }`); },
                () => inLoop(() => `loop { ${block(level - 1)} ${chance(80) ? `if ${expression('bool', 1)} { break; }` : ''} }`),
                () => { const condition = outOfLoops(() => expression('bool', 1)); return inLoop(label => `'${label}: while ${condition} { ${block(level - 1)} }`, true); });
        if (loops.length && chance(40))
            return `if ${expression('bool', 1)} { ${pick(['break', 'continue'])}${chance(40) && loops.at(-1) ? ` '${loops.at(-1)}` : ''}; }`;
        if (chance(6))
            return `if ${expression('bool', 1)} { return ${expression(returns, 1)}; }`;
        return pick(choices)();
    };
    const outOfLoops = write => { const outer = loops; loops = []; const text = write(); loops = outer; return text; };
    const inLoop = (write, labelled) => { const label = labelled ? `l${names++}` : ''; loops.push(label); const text = write(label); loops.pop(); return text; };
    const block = (level, size = 1 + random(3)) =>
    {
        if (++depth > 6) { depth--; return ''; }
        const outer = scope;
        const text = level < 0 ? '' : Array.from({ length: size }, () => statement(level)).join(' ');
        scope = outer;
        depth--;
        return text;
    };
    const define = (name, parameters, result, method) =>
    {
        scope = parameters.map((type, index) => ({ name: method && !index ? 'self' : `p${index}`, type, mutable: chance(40) }));
        names = 0; loops = []; returns = result; depth = 0;
        const signature = scope.map(({ name: parameter, type, mutable }) => `${mutable ? 'mut ' : ''}${parameter}${parameter === 'self' ? '' : `: ${type}`}`).join(', ');
        const body = Array.from({ length: 2 + random(6) }, () => `    ${statement(2)}`).join('\n');
        return `${pick(['', '', '#[inline] ', '#[inline(never)] ', '#[cold] '])}pub fn ${name}(${signature}) -> ${result} {\n${body}\n    ${expression(result, 3)}\n}`;
    };
    const lines = ['#![allow(warnings, arithmetic_overflow, unconditional_panic, static_mut_refs)]', ...[...integers, ...floats].map(type => `fn id_${type}(x: ${type}) -> ${type} { x }`)];
    for (let i = 0, made = random(6); i < made; i++)
    {
        const fields = Array.from({ length: pick([0, 1, 1, 2, 2, 2, 3, 3, 4, 6]) }, (_, index) => ({ name: String(index), type: anyType() }));
        const form = pick(['tuple', 'named', 'named', undefined]);
        if (!form)
        {
            const type = `(${fields.map(field => field.type).join(', ')}${fields.length === 1 ? ',' : ''})`;
            if (fields.length && !partsOf(type))
                aggregates.push({ type, fields });
            continue;
        }
        if (form === 'named')
            fields.forEach((field, index) => field.name = `f${index}`);
        const type = `crate::t${i}::T${i}`;
        // (a type that cannot be copied: many programs with one are refused, by both)
        const holdsOwned = fields.some(field => /T\d/.test(field.type) && field.type.match(/T\d+/g).some(name => owned.has(name)));
        if (holdsOwned || chance(15)) owned.add(`T${i}`);
        lines.push(`mod t${i} { ${owned.has(`T${i}`) ? '' : '#[derive(Clone, Copy)] '}pub struct T${i}${form === 'named' ? ` { ${fields.map(field => `pub ${field.name}: ${field.type}`).join(', ')} }` : `(${fields.map(field => `pub ${field.type}`).join(', ')});`} }`);
        aggregates.push({ type, fields, form });
    }
    for (let i = 0; i < 6; i++)
    {
        const item = { name: `S${i}`, module: `g${i % 2}`, type: anyType(), mutable: chance(60) };
        // (nothing can be moved out of one)
        if ([...owned].some(name => new RegExp(`${name}\\b`).test(item.type)))
            item.type = scalarType();
        lines.push(`mod ${item.module}${i} { pub static ${item.mutable ? 'mut ' : ''}${item.name}: ${item.type} = ${literal(item.type)}; }`);
        statics.push({ ...item, module: `${item.module}${i}` });
    }
    for (let i = 0; i < 4; i++)
    {
        const parameters = Array.from({ length: random(5) }, anyType);
        const result = anyType();
        const module = `m${i}`;
        const structs = aggregates.filter(aggregate => aggregate.form);
        if (structs.length && chance(40))
        {
            const owner = pick(structs).type;
            parameters.unshift(owner);
            lines.push(`mod ${module} { impl ${owner} {`, define(`f${i}`, parameters, result, true), '} }');
            functions.push({ name: `f${i}`, module, parameters, result, owner });
            continue;
        }
        lines.push(`mod ${module} {`, define(`f${i}`, parameters, result), '}');
        functions.push({ name: `f${i}`, module, parameters, result });
    }
    scope = []; loops = []; names = 0; depth = 0; returns = undefined;
    lines.push(`fn main() {\n${functions.map(({ name, module, parameters, owner }) => `    ${owner ?? module}::${name}(${parameters.map(literal).join(', ')});`).join('\n')}\n}`);
    return lines.join('\n') + '\n';
}

const print = text => process.stdout.write(`${text}\n`);
console.log = () => undefined;
const toolchain = findToolchain();
const directory = mkdtempSync(path.join(tmpdir(), 'psot-rust-fuzz-'));
const totals = { identical: 0, different: 0, failed: 0, rejected: 0, accepted: 0 };
for (let seed = first; seed < first + count; seed++)
{
    const name = `p${seed}`;
    const folder = path.join(directory, name);
    mkdirSync(folder);
    process.chdir(folder);
    const source = generator(seed);
    writeFileSync(`${name}.rs`, source);
    const rustc = spawnSync('rustc', ['--emit=obj', '-o', 'rustc.o', `${name}.rs`], { encoding: 'utf8', timeout: 60000 });
    if (rustc.status !== 0)
    {
        totals.rejected++;
        try
        {
            compileRust(source, `${name}.rs`, toolchain);
            totals.accepted++;
            print(`${folder}: only rustc rejects it: ${/^error.*/m.exec(rustc.stderr)?.[0]}`);
        }
        catch {}
        if (process.env.SHOW_REJECTED)
            print(`${name}: rustc: ${/^error.*/m.exec(rustc.stderr)?.[0]}`);
        continue;
    }
    try
    {
        assemble(compileRust(source, `${name}.rs`, toolchain).program, 'ours.o');
        const same = readFileSync('rustc.o').equals(readFileSync('ours.o'));
        totals[same ? 'identical' : 'different']++;
        if (!same)
            print(`${folder}: different`);
    }
    catch (error)
    {
        totals.failed++;
        print(`${folder}: ${String(error.stderr || error.message).trim().split('\n')[0].slice(0, 200)}`);
    }
}
print(JSON.stringify(totals));
process.exitCode = totals.different || totals.failed || totals.accepted ? 1 : 0;
