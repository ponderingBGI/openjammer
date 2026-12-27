/**
 * Headless `find` engine for `openjammer-agent --patch <song.oj>`:
 * searches loaded kinds/plugins, add-ons, and local sample libraries
 * (`--samples <dir>` / `OPENJAMMER_SAMPLES`) by musical words, BPM ranges,
 * musical keys, and timbre synonyms — with zero browser or DOM dependencies.
 */

import { readdirSync, realpathSync, statSync } from 'node:fs';
import { basename, extname, join, relative, resolve } from 'node:path';
import type { Addon, Kind } from '../../../src/core/protocol';
import { keyAsked } from '../../../src/core/songKeys';

const SOUND_EXTS = new Set(['.wav', '.flac', '.ogg', '.mp3', '.aif', '.aiff', '.m4a', '.opus']);
const MOST_PER_SECTION = 40;
const MAX_SCAN_FILES = 50_000;

/** Musical synonym expansions so plain musical descriptions find matching OpenJammer kinds & samples. */
const SYNONYMS: Readonly<Record<string, readonly string[]>> = {
    echo: ['delay', 'tape', 'dub'],
    space: ['reverb', 'room', 'hall', 'plate'],
    hall: ['reverb', 'room', 'space'],
    room: ['reverb', 'space', 'hall'],
    warm: ['lowpass', 'filter', 'poly', 'pad', 'analog', 'synth', 'tape'],
    bright: ['highpass', 'pluck', 'lead', 'bell', 'fm', 'top'],
    pad: ['poly', 'synth', 'strings', 'chord', 'ambient'],
    lead: ['poly', 'synth', 'pluck', 'saw', 'mono'],
    bass: ['sub', 'poly', 'synth', 'saw', '808', 'lowpass'],
    sub: ['sine', 'bass', '808', 'low'],
    beat: ['drums', 'kick', 'snare', 'hat', 'perc', 'rhythm'],
    drum: ['drums', 'kick', 'snare', 'hat', 'perc'],
    drums: ['drum', 'kick', 'snare', 'hat', 'kit', 'perc'],
    guitar: ['pluck', 'string', 'acoustic'],
    keys: ['poly', 'piano', 'organ', 'rhodes', 'electric'],
    piano: ['poly', 'keys', 'acoustic'],
    distort: ['drive', 'saturate', 'fuzz', 'overdrive', 'clip'],
    saturation: ['drive', 'overdrive', 'warm', 'tape'],
    squash: ['compress', 'compressor', 'limit', 'limiter'],
    lfo: ['mod', 'sway', 'wobble', 'vibrato', 'tremolo'],
    wobble: ['lfo', 'filter', 'lowpass', 'mod'],
};

export interface SampleEntry {
    path: string;
    relPath: string;
    name: string;
    lower: string;
    bpm?: number;
    key?: string;
    isLoop: boolean;
    tags: string[];
}

const BPM_RE = /(?:^|[^a-z0-9])(\d{2,3})\s*bpm(?:[^a-z0-9]|$)|(?:^|[^a-z0-9])(6\d|7\d|8\d|9\d|1\d\d|200)(?:[^a-z0-9]|$)/i;
const LOOP_RE = /(?:^|[^a-z0-9])loops?(?:[^a-z0-9]|$)/i;

function parseSampleMeta(absPath: string, root: string): SampleEntry {
    const relPath = relative(root, absPath).replace(/\\/g, '/');
    const ext = extname(absPath);
    const name = basename(absPath, ext);
    const searchable = `${relPath} ${name}`;
    const lower = searchable.toLowerCase();

    const bpmMatch = BPM_RE.exec(searchable);
    const rawBpm = bpmMatch ? Number(bpmMatch[1] ?? bpmMatch[2]) : NaN;
    const bpm = Number.isFinite(rawBpm) && rawBpm >= 50 && rawBpm <= 220 ? rawBpm : undefined;

    let key: string | undefined;
    for (const token of searchable.split(/[\s_\-/.,()[\]]+/)) {
        if (!token || token.length > 7) continue;
        const parsed = keyAsked(token);
        if (parsed) {
            key = parsed;
            break;
        }
    }

    const dirParts = relPath
        .split('/')
        .slice(0, -1)
        .filter((p) => p && p !== '.');

    return {
        path: absPath,
        relPath,
        name,
        lower,
        bpm,
        key,
        isLoop: LOOP_RE.test(searchable),
        tags: dirParts.slice(-3),
    };
}

/** Recursively scan sample directories, caching the parsed index per resolved root. */
export class SampleIndex {
    readonly #cache = new Map<string, SampleEntry[]>();

    entries(dirs: readonly string[]): SampleEntry[] {
        const out: SampleEntry[] = [];
        for (const rawDir of dirs) {
            const root = resolve(rawDir);
            let cached = this.#cache.get(root);
            if (!cached) {
                cached = this.#scanDir(root);
                this.#cache.set(root, cached);
            }
            for (const entry of cached) out.push(entry);
        }
        return out;
    }

    invalidate(): void {
        this.#cache.clear();
    }

    #scanDir(root: string): SampleEntry[] {
        const result: SampleEntry[] = [];
        const visited = new Set<string>();
        const stack: string[] = [root];
        while (stack.length && result.length < MAX_SCAN_FILES) {
            const dir = stack.pop()!;
            let realDir: string;
            try {
                realDir = realpathSync(dir);
            } catch {
                continue;
            }
            if (visited.has(realDir)) continue;
            visited.add(realDir);
            let entries: string[];
            try {
                entries = readdirSync(dir);
            } catch {
                continue;
            }
            for (const entry of entries) {
                if (entry.startsWith('.')) continue;
                const full = join(dir, entry);
                let st;
                try {
                    st = statSync(full);
                } catch {
                    continue;
                }
                if (st.isDirectory()) {
                    stack.push(full);
                } else if (st.isFile() && SOUND_EXTS.has(extname(entry).toLowerCase())) {
                    result.push(parseSampleMeta(full, root));
                    if (result.length >= MAX_SCAN_FILES) break;
                }
            }
        }
        return result;
    }
}

interface ParsedQuery {
    scope: 'all' | 'kinds' | 'instruments' | 'effects' | 'sounds' | 'addons';
    terms: string[];
    bpmMin?: number;
    bpmMax?: number;
    key?: string;
    wantLoop?: boolean;
}

function parseQuery(raw: string): ParsedQuery {
    const tokens = raw.trim().split(/\s+/).filter(Boolean);
    let scope: ParsedQuery['scope'] = 'all';
    if (tokens.length) {
        const head = tokens[0]!.toLowerCase();
        if (head === 'kinds' || head === 'instruments' || head === 'effects' || head === 'sounds' || head === 'addons') {
            scope = head;
            tokens.shift();
        }
    }

    let bpmMin: number | undefined;
    let bpmMax: number | undefined;
    let key: string | undefined;
    let wantLoop: boolean | undefined;
    const terms: string[] = [];

    for (const token of tokens) {
        const range = /^(\d{2,3})-(\d{2,3})$/.exec(token);
        if (range) {
            const lo = Number(range[1]);
            const hi = Number(range[2]);
            if (lo >= 40 && hi <= 260 && lo <= hi) {
                bpmMin = lo;
                bpmMax = hi;
                continue;
            }
        }
        const singleBpm = /^(\d{2,3})(?:bpm)?$/i.exec(token);
        if (singleBpm) {
            const v = Number(singleBpm[1]);
            if (v >= 50 && v <= 220) {
                bpmMin = v - 4;
                bpmMax = v + 4;
                continue;
            }
        }
        const maybeKey = keyAsked(token);
        if (maybeKey && token.length <= 7) {
            key = maybeKey;
            continue;
        }
        const low = token.toLowerCase();
        if (low === 'loop' || low === 'loops') {
            wantLoop = true;
            continue;
        }
        terms.push(low);
    }

    return { scope, terms, bpmMin, bpmMax, key, wantLoop };
}

function isInstrumentKind(kind: Kind): boolean {
    return kind.id.startsWith('instrument.') || (kind.in.some((p) => p.type === 'note') && kind.out.some((p) => p.type === 'audio'));
}

function isEffectKind(kind: Kind): boolean {
    return kind.in.some((p) => p.type === 'audio') && kind.out.some((p) => p.type === 'audio') && !isInstrumentKind(kind);
}

function scoreText(haystack: string, id: string, terms: readonly string[]): number {
    if (!terms.length) return 1;
    let score = 0;
    const idLow = id.toLowerCase();
    for (const term of terms) {
        if (idLow === term || idLow.endsWith(`.${term}`)) {
            score += 12;
        } else if (idLow.includes(term)) {
            score += 8;
        } else {
            const syns = SYNONYMS[term];
            const exactKindSyn = syns?.find((s) => idLow === s || idLow.endsWith(`.${s}`));
            if (exactKindSyn) {
                score += 7;
            } else if (haystack.includes(term)) {
                score += 5;
            } else {
                const synHit = syns?.find((s) => idLow.includes(s) || haystack.includes(s));
                if (synHit) score += 3;
                else return 0;
            }
        }
    }
    return score;
}

export interface HeadlessFindInput {
    query: string;
    kinds: ReadonlyMap<string, Kind>;
    addons?: readonly Addon[];
    samples?: readonly SampleEntry[];
}

/** Search kinds, plugins, sample libraries, and add-ons in headless mode. */
export function runHeadlessFind({ query, kinds, addons = [], samples = [] }: HeadlessFindInput): string {
    const parsed = parseQuery(query);
    const sections: string[] = [];

    // 1. Kinds & hosted plugins
    if (parsed.scope === 'all' || parsed.scope === 'kinds' || parsed.scope === 'instruments' || parsed.scope === 'effects') {
        const hits: Array<{ score: number; line: string }> = [];
        for (const kind of kinds.values()) {
            if (parsed.scope === 'instruments' && !isInstrumentKind(kind)) continue;
            if (parsed.scope === 'effects' && !isEffectKind(kind)) continue;
            const role = isInstrumentKind(kind) ? 'instrument' : isEffectKind(kind) ? 'effect' : kind.plugin ? 'plugin' : 'node';
            const ports = [...kind.in.map((p) => p.name), ...kind.out.map((p) => p.name)].join(' ');
            const haystack = `${kind.id} ${role} ${ports}`.toLowerCase();
            const score = scoreText(haystack, kind.id, parsed.terms);
            if (score <= 0) continue;
            const shortPorts = kind.in.slice(0, 4).map((p) => p.name).join(', ');
            hits.push({
                score,
                line: `${kind.id}   ${role}${shortPorts ? `   (in: ${shortPorts})` : ''}`,
            });
        }
        hits.sort((a, b) => b.score - a.score || a.line.localeCompare(b.line));
        if (hits.length) {
            const shown = hits.slice(0, MOST_PER_SECTION).map((h) => h.line);
            const more = hits.length > shown.length ? `\n...and ${hits.length - shown.length} more kinds` : '';
            sections.push(`Kinds (${hits.length}):\n${shown.join('\n')}${more}`);
        }
    }

    // 2. Local sample libraries (--samples / OPENJAMMER_SAMPLES)
    if (samples.length && (parsed.scope === 'all' || parsed.scope === 'sounds' || parsed.scope === 'instruments')) {
        const hits: Array<{ score: number; line: string }> = [];
        for (const s of samples) {
            if (parsed.bpmMin !== undefined && (s.bpm === undefined || s.bpm < parsed.bpmMin || s.bpm > (parsed.bpmMax ?? parsed.bpmMin))) continue;
            if (parsed.key !== undefined && s.key !== parsed.key) continue;
            if (parsed.wantLoop && !s.isLoop) continue;
            const score = scoreText(s.lower, s.name, parsed.terms);
            if (score <= 0) continue;
            const meta = [s.bpm && `${s.bpm} bpm`, s.key, s.isLoop && 'loop', ...s.tags].filter(Boolean).join(', ');
            hits.push({
                score,
                line: `${s.path}   ${s.name}${meta ? `   (${meta})` : ''}`,
            });
        }
        hits.sort((a, b) => b.score - a.score || a.line.localeCompare(b.line));
        if (hits.length) {
            const shown = hits.slice(0, MOST_PER_SECTION).map((h) => h.line);
            const more = hits.length > shown.length ? `\n...and ${hits.length - shown.length} more sounds` : '';
            sections.push(`Sounds (${hits.length}):\n${shown.join('\n')}${more}`);
        }
    }

    // 3. Add-ons (when query matches an available add-on)
    if (addons.length && (parsed.scope === 'all' || parsed.scope === 'addons')) {
        const hits: Array<{ score: number; line: string }> = [];
        for (const addon of addons) {
            const haystack = `${addon.id} ${addon.title} ${addon.says}`.toLowerCase();
            const score = scoreText(haystack, addon.id, parsed.terms);
            if (score <= 0) continue;
            hits.push({
                score,
                line: `${addon.id}   ${addon.title} (${addon.on ? 'installed' : 'not installed; use addons add=' + addon.id})   ${addon.says}`,
            });
        }
        hits.sort((a, b) => b.score - a.score || a.line.localeCompare(b.line));
        if (hits.length) {
            sections.push(`Add-ons (${hits.length}):\n${hits.slice(0, MOST_PER_SECTION).map((h) => h.line).join('\n')}`);
        }
    }

    if (!sections.length) {
        const hint = !samples.length ? ' Pass `--samples <dir>` or set `OPENJAMMER_SAMPLES` to include local sample libraries.' : '';
        return `Nothing matched "${query}".${hint}`;
    }
    return sections.join('\n\n');
}
