/**
 * The free plugins the desktop app can fetch by name: writes
 * `src-tauri/plugins/list.json` from the Open Audio Stack registry
 * (https://github.com/open-audio-stack/open-audio-stack-registry, CC0-1.0),
 * which its community keeps. Run `bun scripts/build-plugin-list.ts` to renew it
 * and commit what changed.
 *
 * The app carries the list, with the SHA-256 of every file in it, so it asks
 * nobody while a person types, and a file that is not the listed one is never
 * unpacked. Only what can be installed as it lies is listed: an archive on
 * GitHub's releases with a CLAP, VST3 or Audio Unit in it, or for Linux a
 * Debian package, which is unpacked as one and never run. No installer. A file
 * its maker took away or replaced since the registry saw it is left out, and the
 * next best of the plugin is taken.
 *
 * What a download gives under other names than its own (a pack, a synthesizer
 * with its effects) no registry says: `src-tauri/plugins/names.json` has it by
 * the plugin's id, each name with the maker it says, as `oj plugins scan` found
 * them on Linux.
 */

import { join } from 'node:path';

import names from '../src-tauri/plugins/names.json';

const REGISTRY = 'https://open-audio-stack.github.io/open-audio-stack-registry/plugins/index.json';
const OUT = join(import.meta.dirname, '..', 'src-tauri', 'plugins', 'list.json');

/** The registry's words for systems and processors, and Rust's. */
const SYSTEMS: Readonly<Record<string, string>> = { linux: 'linux', mac: 'macos', win: 'windows' };
const PROCESSORS: Readonly<Record<string, string>> = { x64: 'x86_64', arm64: 'aarch64' };
/** The formats, the one to take first before the others. */
const FORMATS = ['clap', 'vst3', 'component'];
/** What the app unpacks (`core_engine/fetch_plugin.rs`). */
const ARCHIVE = /\.(zip|tar\.gz|tgz|tar\.xz)$/i;
const PACKAGE = /\.deb$/i;
const RELEASE = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/releases\/download\/[^?#]+$/;
/** Files that are what the registry says and give no plugin, by SHA-256. All are for Linux. */
const USELESS: ReadonlySet<string> = new Set([
    // Its gzip ends in a wrong checksum.
    'd2b85e2ab9bff1ff8259a82411a443a8750b35c4c5776f0547603d6645a303ab', // Floe 2.0.9
    // No VST3 in it, only a library.
    '60893ff7fcd0d8cc50fb70b27aed8a11ab8c8055e030fa0324574f48b0746ea2', // Setekh
    // A VST3 that is one file, which no host on Linux opens.
    '034ec5715e7eed2e1030fbe5f93e40a35fcee59e8a49c652150811474d38c1af', // MPE Emulator 1.2.4
    // The library in it is not named as its bundle, so no host finds it.
    'b3d970780ff9b7f8dd8524583924772d8c58368644e133c84ce176f494ee372b', // Audio Restoration 1.6.36
    'bfe99e51e9afa37702da800f89a9654c33d1335f88f5b6950d479b6b83c25093', // Granola
    // Made against libraries that few computers have and that are not in it: Intel's IPP, yaml-cpp.
    '70bcc4a7c4d66c156ce4521d0b43976088711461ebe14c88f8184e74db1740d0', // Key Detect 0.0.1
    '5725b1818b1e935fb814475bc2f2e57561e0db235f3da9924c416954445853ae', // osccontrol-light
    // Made for a Linux newer than the most have (glibc 2.43), and against a library that is not in it.
    '59b7915a91b896e71b151b94a134424de2dc24005315b2257b8bc83138c15be7', // MidiMonitor
    '39709ecbea8e8e3cc049cc0cc96c208429f8c40a5feb22996d9c4dd0443573ce', // SpectMorph 1.0.0 beta 3
    // Crashes while it is loaded.
    '4f304e5ac4275ecfbcc625acfd8dc7a0f6a5ae3553389ecd5af00d27da34b540', // TetraOP 1.0.3
    // End by an error of their own as soon as sound goes through them.
    'c3e8a233f9d74f523741fe28cd6a592df69517ce0845ad56a6077678322f13b1', // Live Sampler 0.0.6
    '01fe42b0a3bdc979ee5fd1ca50c8f8162679e6da0613d0809c38fdd4783137f0', // Beatrec 0.2.1
    // The same versions in another build, not tried by themselves.
    '9d17a3791a009daea7a5e753c0394f0587c9c03a2ba1216a1c9e18acf47bfda8', // Live Sampler 0.0.6 with another window
    'ad7383651a2f1b867aebf44553400e40532ddb1705ba853e42158da364d98303', // Beatrec 0.2.1 as VST3
    // Load and give no sound, played with nothing set.
    '0fefeab85d531e4f7d71a4e8fa2080abc358ce3f7e2ce7e61c6a1c8b5c76d968', // Wavetable: its tables are found in /usr/share only
    'dac888c983e6f0060e99bda1e0109e90751e3a04ae08bae1af965321a5d1d68a', // SmartGuitarPedal 1.5
    'b33788ecb1d98a8e0b6ba5df1739928661606052609c61193cdb9fea904e9c33', // Mucap 0.9.0: records notes to a file
    'e3d26fa15f960a2f7e6a9b32f4a442d590a7854d57383448e13605aebcfb5470', // Element 1.0.0: an empty host for other plugins
]);
/**
 * The folder with a plugin's sounds in its Debian package's `usr/share`, which
 * the plugin finds in `~/.local/share` too. Its archive lacks them.
 */
const SOUNDS: Readonly<Record<string, string>> = {
    'surge-synthesizer/ob-xf': 'Surge Synth Team/OB-Xf',
    'surge-synthesizer/surge': 'surge-xt',
};
/** How many files are asked about at once. */
const AT_ONCE = 24;
/** No plugin to have while the music waits. */
const MOST = 400e6;

interface RegistryFile {
    systems: Array<{ type: string }>;
    architectures: string[];
    contains: string[];
    type: string;
    size: number;
    sha256: string;
    url: string;
}
interface RegistryPlugin {
    version: string;
    versions: Record<string, { name: string; author: string; type: string; tags?: string[]; files: RegistryFile[] }>;
}

/** The files for one system and processor: those with the best format in them first, of those the archives (or else `packages`), and of those the smallest. */
function filesFor(files: readonly RegistryFile[], system: string, processor: string, packages: boolean): RegistryFile[] {
    const formats = FORMATS.filter((format) => format !== 'component' || system === 'mac');
    const best = ({ contains }: RegistryFile) => formats.findIndex((format) => contains.includes(format));
    const worse = ({ url }: RegistryFile) => Number(PACKAGE.test(url) !== packages);
    return files
        .filter((file) => file.systems.some(({ type }) => type === system) && file.architectures.includes(processor)
            && best(file) >= 0 && (file.type === 'archive' && ARCHIVE.test(file.url) || PACKAGE.test(file.url)) && RELEASE.test(file.url) && /^[0-9a-f]{64}$/.test(file.sha256) && file.size > 0 && file.size <= MOST)
        .sort((a, b) => best(a) - best(b) || worse(a) - worse(b) || a.size - b.size);
}

const asked = new Map<string, Promise<boolean>>();
/** Whether the file is still there, as long as it was. */
function isThere({ url, size, sha256 }: RegistryFile): Promise<boolean> {
    const ask = async (tries = 4): Promise<boolean> => {
        const answer = await fetch(url, { method: 'HEAD' }).catch(() => undefined);
        if (answer?.status === 404) return false;
        if (answer?.ok) return Number(answer.headers.get('content-length')) === size;
        // Not an answer about the file: a list with holes in it is worse than none.
        if (tries === 1) throw new Error(`${url}: ${answer?.status ?? 'no answer'}`);
        await Bun.sleep(3000);
        return ask(tries - 1);
    };
    const there = asked.get(url) ?? (USELESS.has(sha256) ? Promise.resolve(false) : ask());
    asked.set(url, there);
    return there;
}

const answer = await fetch(REGISTRY);
if (!answer.ok) throw new Error(`${REGISTRY}: ${answer.status}`);
const registry = await answer.json() as Record<string, RegistryPlugin>;
const left: string[] = [];
const gives: Readonly<Record<string, string[][]>> = names;

async function line([id, plugin]: [string, RegistryPlugin]) {
    const { name, author, type, tags = [], files } = plugin.versions[plugin.version]!;
    const get: Record<string, { url: string; sha256: string; size: number; share?: string }> = {};
    for (const [system, os] of Object.entries(SYSTEMS)) {
        for (const [processor, arch] of Object.entries(PROCESSORS)) {
            for (const file of filesFor(files, system, processor, id in SOUNDS)) {
                if (await isThere(file)) {
                    get[`${os}-${arch}`] = { url: file.url, sha256: file.sha256, size: file.size, ...(PACKAGE.test(file.url) && id in SOUNDS && { share: SOUNDS[id] }) };
                    break;
                }
                left.push(file.url);
            }
        }
    }
    if (!Object.keys(get).length) return [];
    const words = [...new Set([type, ...tags].map((word) => word.toLowerCase()))].filter((word) => word !== name.toLowerCase()).sort();
    return [{ id, name: name.trim(), by: author.trim(), words, ...(gives[id] && { gives: gives[id] }), get }];
}

const waiting = Object.entries(registry);
const lines: Awaited<ReturnType<typeof line>> = [];
await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (let next = waiting.shift(); next; next = waiting.shift()) lines.push(...await line(next));
}));
lines.sort((a, b) => a.id < b.id ? -1 : 1);

// A plugin to a line, so that a change is read as one.
await Bun.write(OUT, `[\n${lines.map((line) => JSON.stringify(line)).join(',\n')}\n]\n`);
console.log(`${lines.length} plugins in ${OUT}`);
if (left.length) console.log(`Left out, gone or not what the registry says:\n${[...new Set(left)].sort().join('\n')}`);
