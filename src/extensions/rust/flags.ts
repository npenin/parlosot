/** The flags of `rustc` this compiler knows; any other is refused, never ignored. */
import { type CrateOptions, gatedConfiguration } from './syntax.js';

/** the configuration `rustc --print cfg` gives for this target, in a debug build */
const targetConfiguration = ['debug_assertions', 'panic="unwind"', 'target_abi=""', 'target_arch="aarch64"', 'target_endian="little"', 'target_env=""',
    'target_family="unix"', 'target_os="macos"', 'target_pointer_width="64"', 'target_vendor="apple"', 'unix',
    ...['8', '16', '32', '64', '128', 'ptr'].map(size => `target_has_atomic="${size}"`), 'target_has_atomic'];
const builtIn = new Set([...targetConfiguration.map(name => name.replace(/=.*/, '')), 'windows', 'test', 'doc', 'doctest', 'miri', 'proc_macro', 'true', 'false', 'crate', 'self', 'super', 'Self', ...gatedConfiguration]);
const expected = /^cfg\(\s*(?:[A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*(?:\s*,\s*values\(\s*(?:(?:"[^"\\]*"|none\(\)|any\(\))(?:\s*,\s*(?:"[^"\\]*"|none\(\)|any\(\)))*)?\s*,?\s*\))?\s*,?)?\s*\)$/;

export function crateOptions(flags: string[]): CrateOptions
{
    const options: CrateOptions = { edition: 2015, cfg: new Set(targetConfiguration) };
    const refuse = (flag: string): never => { throw new Error(`the flag '${flag}' is not supported`); };
    for (let index = 0; index < flags.length; index++)
    {
        const flag = flags[index]!;
        const [, name, attached] = /^(--[\w-]+|-[AWC])=?(.*)$/.exec(flag) ?? refuse(flag);
        const value = attached || (flags[++index] ?? refuse(flag));
        switch (name)
        {
            case '--edition':
                if (!/^(2015|2018|2021|2024)$/.test(value))
                    refuse(`${flag} ${value}`);
                options.edition = Number(value);
                break;
            case '--cfg':
            {
                const configuration = /^([A-Za-z_]\w*)(?:\s*=\s*("[^"\\]*"))?$/.exec(value) ?? refuse(`--cfg ${value}`);
                if (builtIn.has(configuration[1]!))
                    refuse(`--cfg ${value}`);
                options.cfg.add(configuration[1]! + (configuration[2] ? `=${configuration[2]}` : ''));
                break;
            }
            // (which names are expected: only warnings depend on it)
            case '--check-cfg':
                if (!expected.test(value))
                    refuse(`--check-cfg ${value}`);
                break;
            case '-A':
            case '-W':
            case '--allow':
            case '--warn':
            case '--force-warn':
                if (!/^[a-z_-]+$/.test(value) || name === '--force-warn' && value === 'warnings')
                    refuse(`${name} ${value}`);
                break;
            case '--crate-type':
                if (!/^(bin|lib|rlib)$/.test(value))
                    refuse(`--crate-type ${value}`);
                options.crateType = value;
                break;
            case '-C':
                if (!/^(debug[-_]assertions(=(y|yes|on|true))?|opt[-_]level=0)$/.test(value))
                    refuse(`-C ${value}`);
                break;
            default:
                refuse(flag);
        }
    }
    return options;
}
