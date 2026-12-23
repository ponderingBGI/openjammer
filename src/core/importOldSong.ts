/**
 * The song of an old project, read onto the core: the old app's arrangement
 * (`arrangement` of a workflow file or a project folder's manifest) becomes
 * the song beside the patch (`<patch>.song`, see "The timeline" in
 * `core/README.md`) and the patch nodes that play it.
 *
 * The old song had a graph of its own (`arr.graph`): its instruments, effects
 * and a speaker, which its tracks named by `ref`. Its nodes come into the
 * patch the way the canvas's do (`importOld.ts`), and each track gets what a
 * track made on the core gets (`trackPatchLines` in `coreSong.ts`): a
 * `timeline.track` node of its id, its clock on the transport's beat, its
 * notes into its instrument, and its strip, an `audio.pan` into an
 * `audio.out` that the node's `gain`, `pan` and `muted` drive. The old song
 * put a track's gain and pan stage just before its speaker (`conduct.ts`);
 * here the strip stands in the same place, and each track plays through an
 * output of its own instead of the one speaker. Where tracks' sounds met
 * before the speaker (two instruments into one reverb), that sound keeps one
 * output, and each track's strip goes on its own sound before they meet, as
 * the mixer puts one before a shared bus: an `audio.pan` and an `audio.gain`
 * its node's `pan` and `level` drive. Sound clips play from the
 * track node's `audio`, joined to its instrument's sound where the old song
 * joined them.
 *
 * Nothing is dropped silently: what the song file cannot hold, or what the
 * importer cannot place without guessing, is written into the report with
 * why. When a whole song cannot be carried (it counts ticks otherwise than
 * the song already beside the patch) none of it is, and the report says so.
 *
 * Pure apart from hashing and the `sound` callback: the kinds, the song the
 * patch has and its transport come in.
 */

import { getNodeDefinition } from '../engine/registry';
import type { NodeType, Position } from '../engine/types';
import { effectLoweringFor, manifestFor, type ParamDecl } from '../engine/manifest';
import { readArrangement } from '../song/project';
import type { Arrangement, ArrangementClip, ArrangementNote, ArrangementTrack, AudioSource, AutomationLane, Location, MidiSource, Source } from '../song/types';
import { blobName, printBlobRef, sha256Hex } from './coreLive';
import { gainFromDb, STRIP_GAIN_KIND as STRIP_GAIN, STRIP_GLIDE } from './coreMixer';
import { readWav } from './coreSamples';
import { CLIP_GAIN_MAX, songFromArrangement, songOps, TRACK_KIND } from './coreSong';
import { songId } from './coreSongNotes';
import { FACE_TABLE } from './faces';
import { OLD_EFFECTS } from './oldEffects';
import { emptyDoc, formatNumber, parseConst, quoteText, type CoreDoc, type Kind, type KindPort } from './protocol';

/** One node of an old project, as `importOld.ts` reads it. */
export interface SongOldNode {
    id: string;
    type: string;
    position: Position;
    data: Record<string, unknown>;
    ports: Array<{ id: string; name?: string; type?: string; direction?: string }>;
}

/** One wire of an old project, as `importOld.ts` reads it. */
export interface SongOldWire {
    sourceNodeId: string;
    sourcePortId: string;
    targetNodeId: string;
    targetPortId: string;
    type?: string;
}

/** What `importOld.ts` makes of an old node: the id and kind it has in the new patch. */
export interface SongNewNode {
    id: string;
    kind: string;
    old: SongOldNode;
    sets: Map<string, string>;
    at: Position;
}

/** The transport the patch has, as the importer is told it. */
export interface PatchTransport {
    id: string;
    bpm: number;
    perBar: number;
    unit: number;
}

/** What the song brought, for the report's summary. */
export interface SongCarried {
    /** The song's name. */
    name: string;
    /** Each track: its `timeline.track` node, its name, and the node it plays (its instrument), if any. */
    tracks: Array<{ id: string; name: string; plays?: string }>;
    clips: number;
    notes: number;
    /** Sounds (audio sources) carried, with their bytes beside the patch. */
    sounds: number;
    locations: number;
    lanes: number;
    /** `92 BPM in 3/4`. */
    tempo: string;
    /** The transport it plays on, and whether the import made it. */
    transport: string;
    transportMade: boolean;
    /** Whether the song went into one the patch already had, after its tracks. */
    joined: boolean;
}

/** A song graph prepared for the import: its nodes and wires, as the canvas's are. */
export interface OldSong {
    arr: Arrangement;
    /** Each song graph node's old id by its ref: `song:<ref>`, made apart from the canvas's ids. */
    keys: ReadonlyMap<string, string>;
    /** The song graph's nodes the patch takes, with ids `song:<ref>`. */
    nodes: SongOldNode[];
    /** Its wires between those nodes. */
    wires: SongOldWire[];
    /** Wires into the song's speakers: where each track's strip goes. */
    toSpeaker: Array<{ wire: SongOldWire; speaker: string }>;
    /** The speakers' data (volume, mute), by ref. */
    speakers: Map<string, Record<string, unknown>>;
    /** A microphone a track names as its ref: its sound was the track's own sound, which the track node's `audio` gives on the core. */
    standIns: Map<string, { track: string; wires: SongOldWire[] }>;
    /** What reading it already could not carry. */
    lost: Array<{ where: string; what: string }>;
}

/** The old ids of the song graph's nodes, as the patch import knows them. */
export const SONG_NODE_PREFIX = 'song:';

const PPQ = 960;
/** A number of the core holds a whole number exactly only up to 2^24 (`core/README.md`, "The timeline"). */
const TICK_MAX = 2 ** 24;

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

/** The keys of an old arrangement this importer reads or knows are not the song (see {@link readSongFile}). */
const KNOWN_KEYS = new Set(['name', 'schemaVersion', 'idCounter', 'tempoBpm', 'ppq', 'timeSignature', 'sampleRate', 'blockSize', 'sources', 'locations', 'graph', 'tracks', 'codeNodes', 'history', 'sections']);

function num(doc: CoreDoc | undefined, id: string, port: string, fallback: number): number {
    const text = doc?.nodes.get(id)?.sets.get(port);
    if (text === undefined) return fallback;
    try {
        const value = parseConst(text);
        return value.type === 'number' && Number.isFinite(value.value) ? value.value : fallback;
    } catch {
        return fallback;
    }
}

/** The id of the `song` node of a song, if it has one. */
function headerOf(song: CoreDoc | undefined): string | undefined {
    for (const [id, n] of song?.nodes ?? []) if (n.kind === 'song') return id;
    return undefined;
}

/**
 * Read an old project's song. `null` when there is none worth a word (no
 * arrangement); `{ why }` when there is one that is not carried at all.
 * `song` is the song beside the patch the import goes into.
 */
export function readOldSong(raw: unknown, song: CoreDoc | undefined, at: Position, canvas: ReadonlySet<string> = new Set()): OldSong | { why: string } | null {
    if (raw === undefined || raw === null) return null;
    if (!isRecord(raw)) return { why: 'the file\'s song is not one the old app wrote (not an object); nothing of it was carried' };
    let arr: Arrangement | undefined;
    try {
        arr = readArrangement(raw);
    } catch (err) {
        return { why: `the song could not be read (${err instanceof Error ? err.message : String(err)}); nothing of it was carried` };
    }
    if (!arr) {
        const version = typeof raw.schemaVersion === 'number' ? raw.schemaVersion : 1;
        return {
            why: version > 2
                ? `the song is saved in a newer format (version ${version}) than this importer reads; nothing of it was carried`
                : 'the song has no tempo, graph or tracks the old app would read; nothing of it was carried',
        };
    }
    const ppq = arr.ppq ?? PPQ;
    if (!Number.isInteger(ppq) || ppq <= 0) return { why: `the song counts ${ppq} ticks a beat, which is no whole number; nothing of it was carried` };
    const header = headerOf(song);
    if (header) {
        const here = num(song, header, 'ppq', PPQ);
        if (here !== ppq) {
            return { why: `the song counts ${ppq} ticks a beat and the song beside this patch counts ${here}; nothing of it was carried, so that no note lands off its beat. Import it into a patch with no song.` };
        }
    }
    const lost: Array<{ where: string; what: string }> = [];
    for (const key of Object.keys(raw)) {
        if (!KNOWN_KEYS.has(key)) lost.push({ where: 'the song', what: `the field "${key}": the importer does not know it, so it is not carried` });
    }

    // The song graph, built as the old app built it (`specToGraph`), one node at a time:
    // a node of a type the registry no longer has is said by the patch import, not thrown.
    const refs = new Map(arr.graph.nodes.map((node) => [node.ref, node]));
    // Each node's old id, `song:<ref>`, apart from every id on the canvas, so that no canvas wire finds a song node.
    const keys = new Map<string, string>();
    const keyed = new Set(canvas);
    for (const ref of refs.keys()) {
        let key = `${SONG_NODE_PREFIX}${ref}`;
        for (let n = 2; keyed.has(key); n++) key = `${SONG_NODE_PREFIX}${ref}~${n}`;
        keyed.add(key);
        keys.set(ref, key);
    }
    const trackOf = new Map<string, string>();
    for (const track of arr.tracks) if (!trackOf.has(track.ref)) trackOf.set(track.ref, track.id ?? track.ref);
    const speakers = new Map<string, Record<string, unknown>>();
    const standIns = new Map<string, { track: string; wires: SongOldWire[] }>();
    const nodes: SongOldNode[] = [];
    const unbound = new Set<string>();
    const ports = new Map<string, SongOldNode['ports']>();
    arr.graph.nodes.forEach((spec, index) => {
        let definition: ReturnType<typeof getNodeDefinition> | undefined;
        try {
            definition = getNodeDefinition(spec.type as NodeType);
        } catch {
            definition = undefined;
        }
        const data = { ...(definition?.defaultData ?? {}), ...(spec.data ?? {}) } as Record<string, unknown>;
        const nodePorts = definition?.defaultPorts.map((port) => ({ id: port.id, name: port.name, type: port.type, direction: port.direction })) ?? [];
        ports.set(spec.ref, nodePorts);
        if (spec.type === 'speaker') {
            speakers.set(spec.ref, data);
            return;
        }
        // A microphone no track records through is left out: an import never opens an input on its own.
        if (spec.type === 'microphone' && !trackOf.has(spec.ref)) {
            unbound.add(spec.ref);
            lost.push({ where: `song: ${spec.ref}`, what: 'a microphone no track records through: left out, so no input is opened' });
            return;
        }
        if (spec.type === 'microphone') {
            standIns.set(spec.ref, { track: trackOf.get(spec.ref)!, wires: [] });
            lost.push({ where: `song: ${spec.ref}`, what: 'the microphone a sound track played through: on the core the track\'s recorded sound comes from its timeline.track node, and a track records through an audio.recorder made when it is armed for sound, so the input is not left open to the speakers' });
            return;
        }
        nodes.push({ id: keys.get(spec.ref)!, type: spec.type, position: { x: at.x + index * 220, y: at.y }, data, ports: nodePorts });
    });
    const wires: SongOldWire[] = [];
    const toSpeaker: OldSong['toSpeaker'] = [];
    for (const conn of arr.graph.connections ?? []) {
        const from = endpoint(conn.from, refs, ports, 'output');
        const to = endpoint(conn.to, refs, ports, 'input');
        // A wire of a microphone left out goes with it, said once with it.
        if ((typeof from !== 'string' && unbound.has(from.ref)) || (typeof to !== 'string' && unbound.has(to.ref))) continue;
        if (typeof from === 'string' || typeof to === 'string') {
            lost.push({ where: `song: ${conn.from} → ${conn.to}`, what: typeof from === 'string' ? from : (to as string) });
            continue;
        }
        const wire: SongOldWire = { sourceNodeId: keys.get(from.ref)!, sourcePortId: from.port.id, targetNodeId: keys.get(to.ref)!, targetPortId: to.port.id, ...(from.port.type ? { type: from.port.type } : {}) };
        if (speakers.has(to.ref)) toSpeaker.push({ wire, speaker: to.ref });
        else if (standIns.has(from.ref)) standIns.get(from.ref)!.wires.push(wire);
        else wires.push(wire);
    }
    return { arr, keys, nodes, wires, toSpeaker, speakers, standIns, lost };
}

/** A wire's end in the song graph, "ref" or "ref:Port Name", as `specToGraph` resolves it; a sentence when it names nothing. */
function endpoint(text: string, refs: ReadonlyMap<string, unknown>, ports: ReadonlyMap<string, SongOldNode['ports']>, direction: 'input' | 'output'): { ref: string; port: SongOldNode['ports'][number] } | string {
    const at = text.indexOf(':');
    const ref = (at < 0 ? text : text.slice(0, at)).trim();
    const name = at < 0 ? undefined : text.slice(at + 1).trim();
    if (!refs.has(ref)) return `the wire names a node "${ref}" the song graph does not have`;
    const candidates = (ports.get(ref) ?? []).filter((port) => port.direction === direction);
    const port = name ? candidates.find((p) => p.name === name) : (candidates.find((p) => p.type === 'audio') ?? candidates[0]);
    if (!port) return `the node "${ref}" has no ${direction} ${name ? `named "${name}"` : 'port'}`;
    return { ref, port };
}

// ============================================================================
// The song after the patch's nodes are planned
// ============================================================================

/** What carrying the song needs of the patch import. */
export interface SongContext {
    song: OldSong;
    kinds: ReadonlyMap<string, Kind>;
    /** Old id → what it became. */
    made: ReadonlyMap<string, SongNewNode>;
    /** The new patch's wires, target → source: changed in place. */
    wires: Map<string, string>;
    /** Nodes the import adds beyond the old ones: added to in place. */
    extra: SongNewNode[];
    /** Every node of the new patch by its id: added to in place. */
    nodeById: Map<string, SongNewNode>;
    /** Take a free patch id. */
    claim: (base: string) => string;
    /** Whether a patch id is free. */
    free: (id: string) => boolean;
    /** The song the patch has already, if any. */
    patchSong?: CoreDoc;
    /** The patch's transport, if it has one. */
    transport?: PatchTransport | null;
    /** The bytes of an old sound, when this computer has them. */
    sound?: (source: { assetId: string; name: string; path?: string }) => Promise<{ name: string; bytes: Uint8Array } | null>;
    /** The old Song node's ids on the canvas: they are the song now, not dropped. */
    lost: (where: string, what: string) => void;
    added: (id: string, kind: string, why: string) => void;
    keepBlob: (blob: { hash: string; name: string; bytes: Uint8Array }) => void;
}

/** What the song became. */
export interface SongMade {
    /** The song's ops, as `<patch>.song` holds them and `song <op>` asks for them. */
    lines: string[];
    carried: SongCarried;
}

const TRANSPORT_KIND = 'ctl.transport';
const STRIP_PAN = 'audio.pan';
const STRIP_OUT = 'audio.out';
const MIX = 'audio.mix';

/** A word a node id may be made of: small letters, digits and `-`. */
function slug(text: string | undefined, fallback: string): string {
    const word = (text ?? '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24);
    return /^[a-z]/.test(word) ? word : fallback;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * Carry the song: the track nodes and their wiring into the patch (through
 * `ctx`), and the song's ops. Call it once the patch's own nodes and wires
 * are planned, before they are laid out.
 */
export async function carrySong(ctx: SongContext): Promise<SongMade> {
    const { song, kinds, made, wires, extra, nodeById, claim } = ctx;
    const arr = song.arr;
    for (const item of song.lost) ctx.lost(item.where, item.what);
    const ppq = arr.ppq ?? PPQ;
    const [perBar, unit] = arr.timeSignature ?? [4, 4];
    const tempo = `${formatNumber(arr.tempoBpm)} BPM in ${perBar}/${unit}`;

    // The names of the song: those it has, and each one this import gives.
    const songTaken = new Set(ctx.patchSong?.nodes.keys() ?? []);
    const header = headerOf(ctx.patchSong);
    const encode = (id: string) => songId(id, new Map());
    /** An id whose name in the song is free, as near `want` as can be. */
    const freeSongId = (want: string) => {
        let id = want;
        for (let n = 2; songTaken.has(encode(id)); n++) id = `${want}~${n}`;
        songTaken.add(encode(id));
        return id;
    };
    if (!header) songTaken.add('song');

    const newNode = (id: string, kind: string, at: Position, sets: Array<[string, string]> = []): SongNewNode => {
        const node: SongNewNode = { id, kind, old: { id: `${SONG_NODE_PREFIX}+${id}`, type: kind, position: at, data: {}, ports: [] }, sets: new Map(sets), at };
        extra.push(node);
        nodeById.set(id, node);
        return node;
    };
    const songKeys = new Set(song.keys.values());
    const songNodes = [...made.values()].filter((node) => songKeys.has(node.old.id));
    const left = songNodes.length ? Math.min(...songNodes.map((node) => node.at.x)) : 0;
    const top = songNodes.length ? Math.min(...songNodes.map((node) => node.at.y)) : 0;
    const right = songNodes.length ? Math.max(...songNodes.map((node) => node.at.x)) : left;

    // ---- the transport -------------------------------------------------------------
    let transportId: string;
    let transportMade = false;
    if (ctx.transport) {
        transportId = ctx.transport.id;
        const here = ctx.transport;
        if (here.bpm !== arr.tempoBpm || here.perBar !== perBar || here.unit !== unit) {
            ctx.lost('the song\'s tempo', `${tempo} in the old song; the patch's transport ${here.id} keeps ${formatNumber(here.bpm)} BPM in ${here.perBar}/${here.unit}, so the song plays at that. Set the transport's bpm, per_bar and unit to hear it as it was`);
        }
    } else {
        transportId = claim('transport');
        transportMade = true;
        const spec = kinds.get(TRANSPORT_KIND);
        const sets: Array<[string, string]> = [['autoplay', '0']];
        const put = (port: string, value: number, said: string) => {
            const input = spec?.in.find((p) => p.name === port);
            let v = value;
            if (input?.min !== undefined) v = Math.max(input.min, v);
            if (input?.max !== undefined) v = Math.min(input.max, v);
            if (v !== value) ctx.lost('the song\'s tempo', `${said} was ${formatNumber(value)}; the transport takes ${formatNumber(input?.min ?? v)} to ${formatNumber(input?.max ?? v)}, so it is ${formatNumber(v)}`);
            sets.push([port, formatNumber(v)]);
        };
        put('bpm', arr.tempoBpm, 'the tempo');
        put('per_bar', perBar, 'the beats in a bar');
        put('unit', unit, 'the beat\'s note value');
        newNode(transportId, TRANSPORT_KIND, { x: left - 400, y: top }, sets);
        ctx.added(transportId, TRANSPORT_KIND, `plays the song at ${tempo}: the patch had no transport`);
    }

    // ---- the sources ---------------------------------------------------------------
    const sources: Record<string, Source> = {};
    /** Sounds the song beside the patch holds already: their clips are carried, the source is not made twice. */
    const alreadyThere = new Set<string>();
    const sourceIds = new Map<string, string>();
    let soundCount = 0;
    let noteCount = 0;
    const tickProblem = (value: number) => !Number.isFinite(value) || value < 0 || value >= TICK_MAX;
    for (const [key, source] of Object.entries(arr.sources ?? {})) {
        const label = `song: ${source.kind === 'audio' ? 'sound' : 'notes'} "${source.name || key}"`;
        if (source.kind === 'midi') {
            const id = freeSongId(source.id);
            const keyed = { clampedKey: 0, clampedVel: 0, far: 0, rounded: 0 };
            const notes: ArrangementNote[] = [];
            source.notes.forEach((note, index) => {
                if (tickProblem(note.tick) || tickProblem(note.tick + Math.max(0, note.durTick))) {
                    keyed.far++;
                    return;
                }
                if (!Number.isInteger(note.tick) || !Number.isInteger(note.durTick)) keyed.rounded++;
                const pitch = Math.max(0, Math.min(127, Math.round(note.pitch)));
                const vel = Math.max(0, Math.min(127, Math.round(note.vel ?? 100)));
                if (pitch !== note.pitch) keyed.clampedKey++;
                if (note.vel !== undefined && vel !== note.vel) keyed.clampedVel++;
                notes.push({ id: freeSongId(note.id ?? `${source.id}.n${index}`), tick: Math.round(note.tick), durTick: Math.max(0, Math.round(note.durTick)), pitch, vel });
            });
            if (keyed.far) ctx.lost(label, `${plural(keyed.far, 'note')} past the 17,000th beat or before the start, where the core cannot place a tick exactly: not carried`);
            if (keyed.clampedKey) ctx.lost(label, `${plural(keyed.clampedKey, 'note')} had a key outside 0 to 127; ${keyed.clampedKey === 1 ? 'it is' : 'they are'} at the nearest key`);
            if (keyed.clampedVel) ctx.lost(label, `${plural(keyed.clampedVel, 'note')} had a velocity outside 0 to 127; ${keyed.clampedVel === 1 ? 'it is' : 'they are'} at the nearest`);
            if (keyed.rounded) ctx.lost(label, `${plural(keyed.rounded, 'note')} lay between ticks; ${keyed.rounded === 1 ? 'it is' : 'they are'} on the nearest tick`);
            const midi: MidiSource = { id, kind: 'midi', name: source.name, notes, lengthTick: Math.max(0, Math.round(source.lengthTick)) };
            sources[id] = midi;
            sourceIds.set(key, id);
            sourceIds.set(source.id, id);
            noteCount += notes.length;
            continue;
        }
        const audio = await carrySound(ctx, source, label);
        if (!audio) continue;
        // The same bytes are one source: in the song already, it is used as it is.
        const id = `src:audio:${audio.hash}`;
        const name = encode(id);
        const there = ctx.patchSong?.nodes.get(name);
        if (!there) songTaken.add(name);
        else if (there.kind !== 'audio') {
            ctx.lost(label, `the song beside the patch has a node ${name} that is not this sound; the sound and its clips are not carried`);
            continue;
        }
        if (!sources[id]) {
            sources[id] = audio.source;
            if (!there) soundCount++;
            else alreadyThere.add(name);
        }
        sourceIds.set(key, id);
        sourceIds.set(source.id, id);
    }

    // ---- the tracks ----------------------------------------------------------------
    /** The instrument a track plays that another track played first, made a second time for it, by track. */
    const twins = new Map<string, SongNewNode>();
    /**
     * A second `node` for the track `trackId`: the same kind and settings,
     * what fed the first fed into it too, and its sound where the first's
     * went, joined with it there, and to the speakers the first reached.
     */
    const twin = (first: SongNewNode, trackId: string, name: string): SongNewNode => {
        const id = claim(`${first.id}-${trackId}`);
        const second = newNode(id, first.kind, { x: first.at.x, y: first.at.y + 160 }, [...first.sets]);
        const spec = kinds.get(first.kind);
        const notesIn = spec?.in.find((p) => p.flow === 'event' && p.type === 'note')?.name;
        for (const [target, source] of [...wires]) {
            const [node, port] = [target.slice(0, target.lastIndexOf('.')), target.slice(target.lastIndexOf('.') + 1)];
            if (node === first.id && port !== notesIn) wires.set(`${id}.${port}`, source);
        }
        for (const out of spec?.out.filter((p) => p.flow === 'stream') ?? []) {
            for (const [target, source] of [...wires]) if (source === `${first.id}.${out.name}`) feed(ctx, target, `${id}.${out.name}`, first.at);
        }
        for (const item of [...song.toSpeaker]) {
            if (item.wire.sourceNodeId === first.old.id) song.toSpeaker.push({ ...item, wire: { ...item.wire, sourceNodeId: `${SONG_NODE_PREFIX}+${id}` } });
        }
        twins.set(trackId, second);
        ctx.added(id, first.kind, `"${name}" played ${first.id} with another track; a notes input takes one wire, so it plays this second one`);
        return second;
    };
    const tracks: ArrangementTrack[] = [];
    const trackNodes = new Map<string, { node: string; old: ArrangementTrack; plays?: SongNewNode; standIn: boolean; gain: number; muted: boolean }>();
    const carried: SongCarried = { name: arr.name, tracks: [], clips: 0, notes: 0, sounds: soundCount, locations: 0, lanes: 0, tempo, transport: transportId, transportMade, joined: header !== undefined };
    let clipCount = 0;
    arr.tracks.forEach((old, index) => {
        const label = `song: track "${old.name || old.id || old.ref}"`;
        // A track's id is its timeline.track node's: free in the patch and in the song.
        const base = slug(old.name, 'track');
        let id = base;
        for (let n = 2; !ctx.free(id) || songTaken.has(id) || id === transportId; n++) id = `${base}-${n}`;
        id = claim(id);
        songTaken.add(id);
        newNode(id, TRACK_KIND, { x: left - 400, y: top + 200 * (index + 1) });
        const standIn = song.standIns.get(old.ref)?.track === (old.id ?? old.ref);
        let plays = standIn ? undefined : made.get(song.keys.get(old.ref) ?? '');
        // Its notes into its instrument.
        const hasNotes = old.clips.some((clip) => sources[sourceIds.get(clip.sourceId) ?? '']?.kind === 'midi');
        if (plays && hasNotes) {
            // An instrument another track played already: the old song played both tracks' notes on it,
            // and an input on the core takes one wire, so this track plays a second one, set as the first.
            const input = (kinds.get(plays.kind)?.in ?? []).find((p) => p.flow === 'event' && p.type === 'note');
            const there = input ? wires.get(`${plays.id}.${input.name}`) : undefined;
            if (there && [...trackNodes.keys()].some((other) => there === `${other}.notes`)) plays = twin(plays, id, old.name || id);
        }
        trackNodes.set(id, { node: id, old, ...(plays ? { plays } : {}), standIn, gain: old.gainDb === undefined ? 1 : gainFromDb(old.gainDb), muted: old.mute === true });
        ctx.added(id, TRACK_KIND, `plays the song's track "${old.name || id}"`);
        wires.set(`${id}.clock`, `${transportId}.beat`);

        if (plays) {
            const input = (kinds.get(plays.kind)?.in ?? []).find((p) => p.flow === 'event' && p.type === 'note');
            if (input && !wires.has(`${plays.id}.${input.name}`)) wires.set(`${plays.id}.${input.name}`, `${id}.notes`);
            else if (hasNotes) ctx.lost(label, input ? `${plays.id}.${input.name} already takes ${wires.get(`${plays.id}.${input.name}`)}; the track's notes are not wired to it` : `the node it played, ${plays.id} (${plays.kind}), takes no notes; wire the track's notes to an instrument on the canvas`);
        } else if (!standIn && hasNotes) {
            const spec = arr.graph.nodes.find((n) => n.ref === old.ref);
            ctx.lost(label, spec
                ? `the node it played (${spec.type}) was not carried, see above; the track is silent until its timeline.track node's notes are wired to an instrument`
                : 'it played no instrument in the old song, so it was silent there; it is silent here until its timeline.track node\'s notes are wired to an instrument');
        }

        // Its mix.
        let gainDb = old.gainDb;
        if (gainDb !== undefined && (!Number.isFinite(gainDb) || gainDb > 12)) {
            ctx.lost(label, `the gain was ${formatNumber(gainDb)} dB; a track's gain on the core is at most +12 dB, so it is +12 dB`);
            gainDb = 12;
        }
        let pan = old.pan;
        if (pan !== undefined && (!Number.isFinite(pan) || pan < -1 || pan > 1)) {
            const was = pan;
            pan = Number.isFinite(pan) ? Math.max(-1, Math.min(1, pan)) : 0;
            ctx.lost(label, `the pan was ${formatNumber(was)}; a pan is -1 to 1, so it is ${formatNumber(pan)}`);
        }
        const track: ArrangementTrack = { id, ref: plays?.id ?? id, clips: [], ...(old.name ? { name: old.name } : {}) };
        if (old.color) {
            if (/^#?[0-9a-f]{6}$/i.test(old.color)) track.color = old.color.startsWith('#') ? old.color : `#${old.color}`;
            else ctx.lost(label, `the colour ${old.color}: the song keeps a colour as six hex digits`);
        }
        if (old.mute) track.mute = true;
        if (old.solo) track.solo = true;
        if (gainDb !== undefined && gainDb !== 0) track.gainDb = gainDb;
        if (pan !== undefined && pan !== 0) track.pan = pan;
        trackNodes.get(id)!.gain = gainDb === undefined ? 1 : gainFromDb(gainDb);

        // Its clips.
        const gone = new Map<string, number>();
        const say = (what: string) => gone.set(what, (gone.get(what) ?? 0) + 1);
        for (const clip of old.clips) {
            const sourceId = sourceIds.get(clip.sourceId);
            const source = sourceId ? sources[sourceId] : undefined;
            const name = clip.name ? `"${clip.name}"` : 'a clip';
            if (!source) {
                say(arr.sources?.[clip.sourceId] ? 'whose source is not carried (see above)' : 'whose source the song does not have');
                continue;
            }
            if (tickProblem(clip.startTick) || tickProblem(clip.startTick + Math.max(0, clip.lengthTick))) {
                say('past the 17,000th beat or before the start, where the core cannot place a tick exactly');
                continue;
            }
            const next: ArrangementClip = { id: freeSongId(clip.id ?? `${id}.c${clipCount}`), sourceId: sourceId!, startTick: Math.round(clip.startTick), lengthTick: Math.max(0, Math.round(clip.lengthTick)) };
            if (clip.sourceStart) next.sourceStart = Math.max(0, Math.round(clip.sourceStart));
            if (clip.mute) next.mute = true;
            if (clip.name) next.name = clip.name;
            if (clip.layerIndex) next.layerIndex = clip.layerIndex;
            if (clip.gain !== undefined && clip.gain !== 1) {
                const gain = Number.isFinite(clip.gain) ? Math.max(0, Math.min(CLIP_GAIN_MAX, clip.gain)) : 1;
                if (gain !== clip.gain) ctx.lost(label, `the gain of ${name} was ${formatNumber(clip.gain)}; a clip's gain is 0 to ${CLIP_GAIN_MAX}, so it is ${formatNumber(gain)}`);
                if (gain !== 1) next.gain = gain;
            }
            for (const [edge, fade] of [['in', clip.fadeIn], ['out', clip.fadeOut]] as const) {
                if (!fade || !(fade.lengthTick > 0)) continue;
                const ticks = Math.min(next.lengthTick, Math.round(fade.lengthTick));
                if (ticks !== fade.lengthTick) ctx.lost(label, `the fade ${edge} of ${name} was ${formatNumber(fade.lengthTick)} ticks; a fade lasts at most its clip, ${next.lengthTick} whole ticks, so it is ${ticks}`);
                if (ticks > 0) next[edge === 'in' ? 'fadeIn' : 'fadeOut'] = { lengthTick: ticks, ...(fade.shape && fade.shape !== 'linear' ? { shape: fade.shape } : {}) };
            }
            if (clip.envelope?.length) ctx.lost(label, `the gain envelope drawn inside ${name}: not on the core yet; its gain and fades came`);
            if (clip.locked) ctx.lost(label, `${name} was locked: the song on the core keeps no lock, so it can be moved`);
            // `domain` and `opaque` were never read by the old app's player: nothing is lost with them.
            track.clips.push(next);
            clipCount++;
        }
        for (const [why, count] of gone) ctx.lost(label, `${plural(count, 'clip')} ${why}: not carried`);
        tracks.push(track);
        carried.tracks.push({ id, name: old.name || id, ...(plays ? { plays: plays.id } : {}) });
    });
    carried.clips = clipCount;
    carried.notes = noteCount;

    // ---- the sound of each track: where its strip goes ---------------------------------
    // A track's sound clips play from its node's `audio`, where the old song played them:
    // into what its instrument fed (`conduct.ts`), joined with the instrument's sound.
    const streamOut = (node: SongNewNode | undefined) => (node ? (kinds.get(node.kind)?.out ?? []).find((p) => p.flow === 'stream') : undefined);
    const loose: string[] = [];
    for (const [id, track] of trackNodes) {
        const hasSound = track.old.clips.some((clip) => sources[sourceIds.get(clip.sourceId) ?? '']?.kind === 'audio');
        if (track.standIn) {
            for (const wire of song.standIns.get(track.old.ref)?.wires ?? []) {
                const to = made.get(wire.targetNodeId);
                const input = to ? (kinds.get(to.kind)?.in ?? []).find((p) => p.flow === 'stream') : undefined;
                if (to && input) feed(ctx, `${to.id}.${input.name}`, `${id}.audio`, to.at);
            }
            if (!(song.standIns.get(track.old.ref)?.wires.length)) loose.push(id);
            for (const item of song.toSpeaker.filter((s) => s.wire.sourceNodeId === song.keys.get(track.old.ref))) item.wire = { ...item.wire, sourceNodeId: `${SONG_NODE_PREFIX}+${id}` };
            continue;
        }
        if (!hasSound) continue;
        const from = track.plays && streamOut(track.plays) ? `${track.plays.id}.${streamOut(track.plays)!.name}` : undefined;
        const consumers = from ? [...wires].filter(([, source]) => source === from).map(([target]) => target) : [];
        const toOutput = song.toSpeaker.some((s) => s.wire.sourceNodeId === track.plays?.old.id);
        if (!from || (!consumers.length && !toOutput)) {
            loose.push(id);
            continue;
        }
        const mix = claim(`${id}-mix`);
        newNode(mix, MIX, { x: (track.plays?.at.x ?? left) + 200, y: (track.plays?.at.y ?? top) + 120 });
        wires.set(`${mix}.a`, from);
        wires.set(`${mix}.b`, `${id}.audio`);
        for (const target of consumers) wires.set(target, `${mix}.audio`);
        ctx.added(mix, MIX, `the sound clips of "${track.old.name || id}" and its instrument meet here, as the old song played them`);
        // What the instrument gave the speaker, the mix gives now.
        for (const item of song.toSpeaker) if (item.wire.sourceNodeId === track.plays!.old.id) item.wire = { ...item.wire, sourceNodeId: `${SONG_NODE_PREFIX}+${mix}` };
    }

    // Which tracks each node's sound comes from, through the new wires.
    const after = new Map<string, Set<string>>();
    for (const [target, source] of wires) {
        const a = source.split('.')[0]!;
        const b = target.slice(0, target.lastIndexOf('.'));
        if (a === transportId) continue;
        if (!after.has(a)) after.set(a, new Set());
        after.get(a)!.add(b);
    }
    const reachedBy = new Map<string, Set<string>>();
    for (const id of trackNodes.keys()) {
        const queue = [id];
        const seen = new Set<string>();
        while (queue.length) {
            const at = queue.shift()!;
            if (seen.has(at)) continue;
            seen.add(at);
            if (!reachedBy.has(at)) reachedBy.set(at, new Set());
            reachedBy.get(at)!.add(id);
            for (const next of after.get(at) ?? []) queue.push(next);
        }
    }

    const stripped = new Set<string>();
    /** Whether the old track has a lane of its gain: on the core it replaces the track's gain while it plays (`Conductor::mix`). */
    const gainLaned = (trackId: string) => (trackNodes.get(trackId)?.old.automation ?? []).some((lane) => lane.ref.endsWith(':output:gain'));
    const strip = (trackId: string, source: string, speakers: string[]) => {
        const at = nodeById.get(source.split('.')[0]!)?.at ?? { x: right, y: top };
        const name = trackNodes.get(trackId)?.old.name || trackId;
        const track = trackNodes.get(trackId)!;
        // The old song's speaker, which every track ended in: its mute goes on into the track; its
        // volume into the track's gain, or, when a lane moves that gain, onto a stage of its own
        // before the strip, so the lane does not lift it.
        let speakerVolume = 1;
        for (const ref of speakers) {
            const data = song.speakers.get(ref) ?? {};
            const volume = typeof data.volume === 'number' && Number.isFinite(data.volume) ? Math.max(0, data.volume) : 1;
            if (volume !== 1) {
                speakerVolume *= volume;
                if (!gainLaned(trackId)) {
                    const was = track.gain;
                    track.gain = Math.max(0, Math.min(4, was * volume));
                    ctx.lost(`song: track "${name}"`, `the song's speaker ${ref} was at ${formatNumber(volume)}; each track has an output of its own on the core, so its gain takes that in: ${formatNumber(track.gain)}${track.gain !== was * volume ? ' (at most 4)' : ''}`);
                }
            }
            if (data.isMuted === true && !track.muted) {
                track.muted = true;
                ctx.lost(`song: track "${name}"`, `the song's speaker ${ref} was muted, so the track was not heard; it is muted here, unmute it in the mixer`);
            }
        }
        let into = source;
        if (speakerVolume !== 1 && gainLaned(trackId)) {
            const stage = claim(`${trackId}-speaker`);
            const volume = Math.min(4, speakerVolume);
            newNode(stage, STRIP_GAIN, { x: right + 200, y: at.y }, [['gain', formatNumber(volume)]]);
            wires.set(`${stage}.audio`, source);
            into = `${stage}.audio`;
            ctx.added(stage, STRIP_GAIN, `the old speaker's volume for "${name}", apart from its gain lane`);
            if (volume !== speakerVolume) ctx.lost(`song: track "${name}"`, `the song's speaker was at ${formatNumber(speakerVolume)}; a gain is at most 4, so it is 4`);
        }
        const pan = claim(`${trackId}-pan`);
        const out = claim(`${trackId}-out`);
        newNode(pan, STRIP_PAN, { x: right + 400, y: at.y });
        newNode(out, STRIP_OUT, { x: right + 800, y: at.y });
        wires.set(`${pan}.audio`, into);
        wires.set(`${out}.audio`, `${pan}.audio`);
        wires.set(`${out}.volume`, `${trackId}.gain`);
        wires.set(`${out}.mute`, `${trackId}.muted`);
        wires.set(`${pan}.pan`, `${trackId}.pan`);
        ctx.added(pan, STRIP_PAN, `the pan of "${name}"'s strip: its timeline.track node's pan moves it`);
        ctx.added(out, STRIP_OUT, `the output of "${name}"'s strip: its gain, mute and solo, and its meter`);
        stripped.add(trackId);
    };
    /**
     * A strip on a track's own sound, for an output its sound shares with
     * others (a bus), as the mixer makes one (`stripLines` in `coreMixer.ts`):
     * where its sound starts (its instrument, its own sound), an `audio.pan`
     * and an `audio.gain` set to glide, put between each sound output and all
     * it fed, driven by the track node's `pan` and `level`. A start another
     * track plays too gets none: its sound is not the track's own. Says
     * whether the track got one.
     */
    const busStripped = new Set<string>();
    const busStrip = (trackId: string): boolean => {
        if (busStripped.has(trackId)) return true;
        const starts = [...wires].filter(([, source]) => source === `${trackId}.notes`).map(([target]) => target.slice(0, target.lastIndexOf('.')));
        if ([...wires.values()].includes(`${trackId}.audio`)) starts.push(trackId);
        const carries = (source: string) => {
            const [at, port] = [source.slice(0, source.lastIndexOf('.')), source.slice(source.lastIndexOf('.') + 1)];
            const node = nodeById.get(at);
            if (!node || node.kind === TRACK_KIND) return port === 'audio';
            const out = kinds.get(node.kind)?.out.find((p) => p.name === port);
            return out ? out.flow === 'stream' : true;
        };
        let made = false;
        for (const start of starts) {
            if ((reachedBy.get(start)?.size ?? 0) > 1) continue;
            const fed = new Map<string, string[]>();
            for (const [target, source] of wires) {
                if (source.slice(0, source.lastIndexOf('.')) !== start || !carries(source)) continue;
                fed.set(source, [...(fed.get(source) ?? []), target]);
            }
            for (const [source, targets] of fed) {
                const y = nodeById.get(start)?.at.y ?? top;
                const pan = claim(`${trackId}-pan`);
                const gain = claim(`${trackId}-gain`);
                newNode(pan, STRIP_PAN, { x: right + 200, y });
                newNode(gain, STRIP_GAIN, { x: right + 400, y }, [['glide', formatNumber(STRIP_GLIDE)]]);
                wires.set(`${pan}.audio`, source);
                wires.set(`${gain}.audio`, `${pan}.audio`);
                for (const target of targets) wires.set(target, `${gain}.audio`);
                wires.set(`${pan}.pan`, `${trackId}.pan`);
                wires.set(`${gain}.gain`, `${trackId}.level`);
                const name = trackNodes.get(trackId)?.old.name || trackId;
                ctx.added(pan, STRIP_PAN, `the pan of "${name}"'s strip, before the output it shares`);
                ctx.added(gain, STRIP_GAIN, `the gain, mute and solo of "${name}"'s strip, before the output it shares`);
                made = true;
            }
        }
        if (made) busStripped.add(trackId);
        return made;
    };
    /** The old speakers' volume and mute, on a bus's output: what every track into it was heard at. */
    const speakerSets = (speakers: readonly string[], what: string): Array<[string, string]> => {
        const sets: Array<[string, string]> = [];
        if (speakers.length !== 1) {
            if (speakers.length > 1) ctx.lost(`song: ${what}`, `it reached ${plural(speakers.length, 'speaker')}; it is heard once, on one output at full volume`);
            return sets;
        }
        const data = song.speakers.get(speakers[0]!) ?? {};
        const volume = typeof data.volume === 'number' && Number.isFinite(data.volume) ? Math.max(0, Math.min(4, data.volume)) : 1;
        if (volume !== 1) sets.push(['volume', formatNumber(volume)]);
        if (data.isMuted === true) sets.push(['mute', '1']);
        return sets;
    };
    // Each wire into a speaker: the strip of the one track whose sound it is, or an output of its own.
    const bySource = new Map<string, string[]>();
    for (const { wire, speaker } of song.toSpeaker) {
        const id = made.get(wire.sourceNodeId)?.id ?? (wire.sourceNodeId.startsWith(`${SONG_NODE_PREFIX}+`) ? wire.sourceNodeId.slice(SONG_NODE_PREFIX.length + 1) : undefined);
        const node = id ? nodeById.get(id) : undefined;
        if (!node) {
            ctx.lost(`song: ${wire.sourceNodeId.slice(SONG_NODE_PREFIX.length)} → ${speaker}`, 'the wire from a node that was not carried');
            continue;
        }
        const out = node.kind === TRACK_KIND ? 'audio' : streamOut(node)?.name;
        if (!out) {
            ctx.lost(`song: ${node.id} → ${speaker}`, `${node.kind} gives no sound to send to the output`);
            continue;
        }
        const source = `${node.id}.${out}`;
        bySource.set(source, [...(bySource.get(source) ?? []), speaker]);
    }
    // All the ways each track's sound reaches a speaker, before any strip goes in: a track
    // heard on one output alone gets that output as its strip; a track whose sound also
    // goes another way, or meets another track's before an output, gets its strip where
    // its sound starts, before the ways part, so its controls hold on every one.
    const ways = new Map<string, number>();
    const meets = new Set<string>();
    for (const source of bySource.keys()) {
        const from = [...(reachedBy.get(source.split('.')[0]!) ?? [])];
        for (const id of from) ways.set(id, (ways.get(id) ?? 0) + 1);
        if (from.length > 1) for (const id of from) meets.add(id);
    }
    const alone = (id: string) => ways.get(id) === 1 && !meets.has(id);
    /** The tracks that get a strip where their sound starts, with an output they are heard on. */
    const bussed = new Map<string, string>();
    for (const [source, speakers] of bySource) {
        const node = source.split('.')[0]!;
        const from = [...(reachedBy.get(node) ?? [])];
        if (from.length === 1 && alone(from[0]!)) {
            strip(from[0]!, source, speakers);
            continue;
        }
        // A bus, or one of a track's ways: an output of its own, as the old speaker was, and a strip on each track's sound before it.
        const out = claim('out');
        newNode(out, STRIP_OUT, { x: right + 800, y: nodeById.get(node)?.at.y ?? top }, speakerSets(speakers, `the sound of ${node}`));
        wires.set(`${out}.audio`, source);
        ctx.added(out, STRIP_OUT, `the song's speaker, for the sound of ${node}`);
        for (const id of from) if (!bussed.has(id)) bussed.set(id, out);
    }
    // Once every output is in place, so that each strip comes before all the ways its track's sound goes.
    for (const [id, out] of bussed) {
        const name = trackNodes.get(id)?.old.name || id;
        if (!busStrip(id)) ctx.lost(`song: track "${name}"`, `its gain, pan, mute and solo are not applied: another track plays its instrument too, so its sound is not its own to set apart. It is heard on ${out}`);
    }
    for (const id of loose) if (!stripped.has(id) && !busStripped.has(id)) strip(id, `${id}.audio`, []);

    // ---- automation ----------------------------------------------------------------
    let laneCount = 0;
    arr.tracks.forEach((old, index) => {
        const track = tracks[index]!;
        const label = `song: track "${old.name || track.id}"`;
        for (const lane of old.automation ?? []) {
            const mapped = mapLane(lane, ctx, lane.ref === old.ref ? twins.get(track.id!) : undefined);
            if (typeof mapped === 'string') {
                ctx.lost(label, `the automation lane ${lane.id ?? `of ${lane.ref}`}: ${mapped}`);
                continue;
            }
            const points = lane.points.filter((point) => !tickProblem(point.tick));
            if (points.length !== lane.points.length) ctx.lost(label, `${plural(lane.points.length - points.length, 'point')} of the lane ${lane.id ?? lane.ref} past the 17,000th beat: not carried`);
            let clamped = 0;
            const values = points.map((point) => {
                const value = mapped.clamp ? Math.max(mapped.clamp[0], Math.min(mapped.clamp[1], point.value)) : point.value;
                if (value !== point.value) clamped++;
                return { tick: Math.round(point.tick), value };
            });
            if (clamped) ctx.lost(label, `${plural(clamped, 'point')} of the lane of ${mapped.target} lay outside ${formatNumber(mapped.clamp![0])} to ${formatNumber(mapped.clamp![1])}; ${clamped === 1 ? 'it is' : 'they are'} at the nearest`);
            const next: AutomationLane = { id: freeSongId(lane.id ?? `${track.id}.a${laneCount}`), ref: mapped.ref(track), param: 0, points: values };
            // As the automation step maps them (`laneSets`): Write is Off, Touch and Latch play; a curve plays as steps, as it did.
            if (lane.state) next.state = lane.state;
            if (lane.interp) next.interp = lane.interp;
            (track.automation ??= []).push(next);
            laneCount++;
        }
    });
    carried.lanes = laneCount;

    // ---- locations -----------------------------------------------------------------
    const locations: Location[] = [];
    const single = new Set(['loop', 'punch', 'songRange']);
    const hadSingle = new Set<string>();
    for (const [, n] of ctx.patchSong?.nodes ?? []) {
        if (n.kind !== 'location') continue;
        const type = n.sets.get('type');
        for (const kind of single) if (type === quoteText(kind)) hadSingle.add(kind);
    }
    for (const location of arr.locations ?? []) {
        const label = `song: ${location.kind} "${location.name || location.id}"`;
        if (tickProblem(location.startTick) || (location.endTick !== undefined && tickProblem(location.endTick))) {
            ctx.lost(label, 'past the 17,000th beat or before the start, where the core cannot place a tick exactly: not carried');
            continue;
        }
        if (single.has(location.kind) && hadSingle.has(location.kind)) {
            ctx.lost(label, `the song beside the patch has a ${location.kind} already, and a song has one: the old one is not carried`);
            continue;
        }
        if (single.has(location.kind)) hadSingle.add(location.kind);
        if (location.locked) ctx.lost(label, 'it was locked: the song on the core keeps no lock, so it can be moved');
        locations.push({ id: freeSongId(location.id ?? `l${locations.length}`), name: location.name, kind: location.kind, startTick: Math.round(location.startTick), ...(location.endTick !== undefined ? { endTick: Math.round(location.endTick) } : {}) });
    }
    carried.locations = locations.length;

    // ---- what else the old song held -------------------------------------------------
    for (const code of arr.codeNodes ?? []) ctx.lost(`song: code node ${code.id}`, 'a node of Faust code on a track: Faust is not on the core');
    if (arr.history && Array.isArray(arr.history.entries) && arr.history.entries.length) {
        ctx.lost('the song', `its ${plural(arr.history.entries.length, 'step')} of undo: an import is one step of undo on the core`);
    }
    // `sampleRate` and `blockSize` were how the old app rendered, not the music: the engine plays at its device's rate.

    // ---- the song's ops ------------------------------------------------------------
    const imported: Arrangement = {
        name: arr.name,
        tempoBpm: arr.tempoBpm,
        ppq,
        timeSignature: [perBar, unit],
        graph: { nodes: [] },
        tracks,
        ...(Object.keys(sources).length ? { sources } : {}),
        ...(locations.length ? { locations } : {}),
    };
    const doc = songFromArrangement(imported, new Map(), header, ctx.patchSong?.nodes.keys());
    if (header) doc.nodes.delete(headerOf(doc)!);
    for (const name of alreadyThere) doc.nodes.delete(name);
    if (header && arr.name) {
        const there = ctx.patchSong!.nodes.get(header)!.sets.get('name');
        if (there !== undefined && there !== quoteText(arr.name)) ctx.lost('the song\'s name', `"${arr.name}": its tracks went into the song beside the patch, which keeps its own name`);
    }
    // Tracks after those the song has, in their order; a gain the speaker's volume moved.
    const orders = [...(ctx.patchSong?.nodes.values() ?? [])].filter((n) => n.kind === 'track').map((n) => Number(n.sets.get('order') ?? 0)).filter(Number.isFinite);
    const first = orders.length ? Math.max(...orders) + 1 : 0;
    for (const [index, track] of tracks.entries()) {
        const n = doc.nodes.get(encode(track.id!));
        if (!n) continue;
        n.sets.set('order', String(first + index));
        const held = trackNodes.get(track.id!)!;
        if (held.gain !== 1) n.sets.set('gain', formatNumber(held.gain));
        else n.sets.delete('gain');
        if (held.muted) n.sets.set('mute', '1');
    }
    return { lines: songOps(emptyDoc(), doc), carried };
}

/** Wire `source` into `target`; when something feeds it already, both meet in a mixer, as the old engine summed them. */
function feed(ctx: SongContext, target: string, source: string, at: Position): void {
    const there = ctx.wires.get(target);
    if (there === undefined || there === source) {
        ctx.wires.set(target, source);
        return;
    }
    const mix = ctx.claim('mix');
    const node: SongNewNode = { id: mix, kind: MIX, old: { id: `${SONG_NODE_PREFIX}+${mix}`, type: MIX, position: at, data: {}, ports: [] }, sets: new Map(), at: { x: at.x - 160, y: at.y + 60 } };
    ctx.extra.push(node);
    ctx.nodeById.set(mix, node);
    ctx.wires.set(`${mix}.a`, there);
    ctx.wires.set(`${mix}.b`, source);
    ctx.wires.set(target, `${mix}.audio`);
    ctx.added(mix, MIX, `${target} heard more than one sound; the core takes one wire an input, so they meet here`);
}

/** The bytes of an old sound as a source of the song, or null (said) when this computer has none. */
async function carrySound(ctx: SongContext, source: AudioSource, label: string): Promise<{ hash: string; source: AudioSource } | null> {
    const found = ctx.sound ? await ctx.sound({ assetId: source.assetId, name: source.name, ...(source.path ? { path: source.path } : {}) }) : null;
    if (!found) {
        ctx.lost(label, `the old app kept recorded sound in its engine, not in the file, and this computer has no copy of it${source.path ? ` (it was at ${source.path})` : ''}; its clips are not carried. Drop the file on the track to bring it back`);
        return null;
    }
    const wav = readWav(found.bytes);
    if (typeof wav === 'string') {
        ctx.lost(label, `the copy found is ${wav}; its clips are not carried`);
        return null;
    }
    if (wav.rate !== source.sampleRate && source.sampleRate > 0) {
        ctx.lost(label, `the copy found is at ${wav.rate} Hz where the old song said ${source.sampleRate} Hz; a clip's start inside it is counted in its own frames, so check where its clips begin`);
    }
    const hash = await sha256Hex(found.bytes);
    const name = blobName(found.name.toLowerCase().endsWith('.wav') ? found.name : `${found.name}.wav`) || 'sound.wav';
    ctx.keepBlob({ hash, name, bytes: found.bytes });
    return {
        hash,
        source: {
            id: `src:audio:${hash}`,
            kind: 'audio',
            name: source.name || name,
            assetId: hash,
            frames: wav.frames,
            sampleRate: wav.rate,
            channels: wav.channels,
            blob: printBlobRef({ hash, name }),
        },
    };
}

/** What an old lane becomes: the arrangement address on the core and the range its values must keep to, or why not. */
type MappedLane = { target: string; ref: (track: ArrangementTrack) => string; clamp?: [number, number] };

/**
 * The core target of an old lane: its track's gain or pan as they were (the
 * old address `<ref>:output:gain`), or the input of the node it moved, when
 * the face table says which input that parameter is (the same value in the
 * same units). Anything else is refused with why: a lane on a guessed input
 * would move the wrong thing.
 */
function mapLane(lane: AutomationLane, ctx: SongContext, own?: SongNewNode): MappedLane | string {
    if (lane.ref.endsWith(':output:gain')) return { target: 'gain', ref: (t) => `${t.ref}:output:gain`, clamp: [-60, 12] };
    if (lane.ref.endsWith(':output:pan')) return { target: 'pan', ref: (t) => `${t.ref}:output:pan`, clamp: [-1, 1] };
    const spec = ctx.song.arr.graph.nodes.find((node) => node.ref === lane.ref);
    if (!spec) return `it moved "${lane.ref}", which the song graph does not have`;
    const node = own ?? ctx.made.get(ctx.song.keys.get(lane.ref) ?? '');
    if (!node) return `the node it moved (${spec.type}) was not carried`;
    let decls: ParamDecl[];
    try {
        decls = spec.type === 'effect' ? effectLoweringFor({ ...getNodeDefinition('effect' as NodeType).defaultData, ...(spec.data ?? {}) }).params : manifestFor(spec.type as NodeType).params;
    } catch {
        return `its node ${spec.type} has no parameters this importer knows`;
    }
    const decl = decls.find((item) => item.id === lane.param);
    if (!decl) return `it moved parameter ${lane.param} of ${spec.type}, which that node does not have`;
    // A group plays as the nodes inside it: its own inputs are no lane's to move (`laneTrouble`).
    if (ctx.kinds.get(node.kind)?.patch) return `${node.id} is a group, and a lane cannot move an input of a group yet`;
    const port = spec.type === 'effect'
        ? Object.values(OLD_EFFECTS).find((effect) => effect.kind === node.kind)?.ports[decl.name]
        : FACE_TABLE.find((item) => item.kind === node.kind && item.type === spec.type)?.bind.find((item) => !item.boolean && item.path[item.path.length - 1] === decl.name)?.port;
    const input: KindPort | undefined = port ? ctx.kinds.get(node.kind)?.in.find((p) => p.name === port && p.flow === 'value' && p.type === 'number') : undefined;
    if (!input) return `${node.id} (${node.kind}) has no input that is the old ${decl.name} in the same units, so the lane is not put on another`;
    const target = `${node.id}.${input.name}`;
    if (ctx.wires.has(target)) return `${target} is wired, and a wire wins over a lane on the core`;
    return { target, ref: () => target, clamp: [input.min ?? -Infinity, input.max ?? Infinity] };
}

