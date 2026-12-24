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
 * GitHub's releases with a CLAP, VST3 or Audio Unit in it, no installer. A file
 * its maker took away or replaced since the registry saw it is left out, and the
 * next best of the plugin is taken.
 */

import { join } from 'node:path';

const REGISTRY = 'https://open-audio-stack.github.io/open-audio-stack-registry/plugins/index.json';
const OUT = join(import.meta.dirname, '..', 'src-tauri', 'plugins', 'list.json');

/** The registry's words for systems and processors, and Rust's. */
const SYSTEMS: Readonly<Record<string, string>> = { linux: 'linux', mac: 'macos', win: 'windows' };
const PROCESSORS: Readonly<Record<string, string>> = { x64: 'x86_64', arm64: 'aarch64' };
/** The formats, the one to take first before the others. */
const FORMATS = ['clap', 'vst3', 'component'];
/** What the app unpacks (`core_engine/fetch_plugin.rs`). */
const ARCHIVE = /\.(zip|tar\.gz|tgz|tar\.xz)$/i;
const RELEASE = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/releases\/download\/[^?#]+$/;
/** Files that are what the registry says and do not unpack, by SHA-256: their gzip ends in a wrong checksum. */
const DAMAGED = new Set(['d2b85e2ab9bff1ff8259a82411a443a8750b35c4c5776f0547603d6645a303ab']); // Floe 2.0.9 for Linux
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

/** The files for one system and processor: those with the best format in them first, and of those the smallest. */
function filesFor(files: readonly RegistryFile[], system: string, processor: string): RegistryFile[] {
    const formats = FORMATS.filter((format) => format !== 'component' || system === 'mac');
    const best = ({ contains }: RegistryFile) => formats.findIndex((format) => contains.includes(format));
    return files
        .filter((file) => file.type === 'archive' && file.systems.some(({ type }) => type === system) && file.architectures.includes(processor)
            && best(file) >= 0 && ARCHIVE.test(file.url) && RELEASE.test(file.url) && /^[0-9a-f]{64}$/.test(file.sha256) && file.size > 0 && file.size <= MOST)
        .sort((a, b) => best(a) - best(b) || a.size - b.size);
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
    const there = asked.get(url) ?? (DAMAGED.has(sha256) ? Promise.resolve(false) : ask());
    asked.set(url, there);
    return there;
}

const answer = await fetch(REGISTRY);
if (!answer.ok) throw new Error(`${REGISTRY}: ${answer.status}`);
const registry = await answer.json() as Record<string, RegistryPlugin>;
const left: string[] = [];

async function line([id, plugin]: [string, RegistryPlugin]) {
    const { name, author, type, tags = [], files } = plugin.versions[plugin.version]!;
    const get: Record<string, { url: string; sha256: string; size: number }> = {};
    for (const [system, os] of Object.entries(SYSTEMS)) {
        for (const [processor, arch] of Object.entries(PROCESSORS)) {
            for (const file of filesFor(files, system, processor)) {
                if (await isThere(file)) {
                    get[`${os}-${arch}`] = { url: file.url, sha256: file.sha256, size: file.size };
                    break;
                }
                left.push(file.url);
            }
        }
    }
    if (!Object.keys(get).length) return [];
    const words = [...new Set([type, ...tags].map((word) => word.toLowerCase()))].filter((word) => word !== name.toLowerCase()).sort();
    return [{ id, name: name.trim(), by: author.trim(), words, get }];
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
