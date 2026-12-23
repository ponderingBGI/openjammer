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
 * GitHub's releases with a CLAP, VST3 or Audio Unit in it, no installer.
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

/** The file for one system and processor: the one with the best format in it, and of those the smallest. */
function fileFor(files: readonly RegistryFile[], system: string, processor: string): RegistryFile | undefined {
    const formats = FORMATS.filter((format) => format !== 'component' || system === 'mac');
    const best = ({ contains }: RegistryFile) => formats.findIndex((format) => contains.includes(format));
    return files
        .filter((file) => file.type === 'archive' && file.systems.some(({ type }) => type === system) && file.architectures.includes(processor)
            && best(file) >= 0 && ARCHIVE.test(file.url) && RELEASE.test(file.url) && /^[0-9a-f]{64}$/.test(file.sha256) && file.size > 0 && file.size <= MOST)
        .sort((a, b) => best(a) - best(b) || a.size - b.size)[0];
}

const answer = await fetch(REGISTRY);
if (!answer.ok) throw new Error(`${REGISTRY}: ${answer.status}`);
const registry = await answer.json() as Record<string, RegistryPlugin>;
const lines = Object.entries(registry).flatMap(([id, plugin]) => {
    const { name, author, type, tags = [], files } = plugin.versions[plugin.version]!;
    const get = Object.fromEntries(Object.entries(SYSTEMS).flatMap(([system, os]) => Object.entries(PROCESSORS).flatMap(([processor, arch]) => {
        const file = fileFor(files, system, processor);
        return file ? [[`${os}-${arch}`, { url: file.url, sha256: file.sha256, size: file.size }]] : [];
    })));
    if (!Object.keys(get).length) return [];
    const words = [...new Set([type, ...tags].map((word) => word.toLowerCase()))].filter((word) => word !== name.toLowerCase()).sort();
    return [{ id, name: name.trim(), by: author.trim(), words, get }];
}).sort((a, b) => a.id < b.id ? -1 : 1);

// A plugin to a line, so that a change is read as one.
await Bun.write(OUT, `[\n${lines.map((line) => JSON.stringify(line)).join(',\n')}\n]\n`);
console.log(`${lines.length} plugins in ${OUT}`);
