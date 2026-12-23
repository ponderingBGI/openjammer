/**
 * An old project, imported into the patch the engine serves: the nodes, wires
 * and places `importOld.ts` makes of it, asked for as ONE edit (one `Ctrl+Z`
 * takes the whole import back), and then the stored bytes the new constants
 * name, sent to the engine.
 *
 * Nothing already in the patch is replaced: what is imported lands to the
 * right of it, under ids it does not use. An old container is made a group
 * (a kind made of a patch in the kinds folder beside the patch) in the same
 * edit, and the old project's song goes into the song beside the patch
 * (`song <op>`), after the tracks it has, in the same edit too: one `Ctrl+Z`
 * takes the nodes, the groups and the song back.
 */

import { getItemFile } from '../store/libraryStore';
import type { CoreGraphBinding } from './coreGraph';
import { refreshMissing } from './coreLiveStore';
import { asWav } from './coreSamples';
import { importOldProject, type CoreImport, type ImportOptions, type ImportReport } from './importOld';
import type { PatchTransport } from './importOldSong';
import { parseSoundLine } from './coreSong';
import { firstTransport } from './coreTransport';
import { parseConst, type CoreDoc } from './protocol';
import { positionOf } from './projection';
import { keysModes } from './keysModes';
import { useGraphStore } from '../store/graphStore';
import { inWebCore } from './coreSwitch';

/** How far to the right of what a patch shows an import lands. */
const GAP = 160;

/** The bytes of an old library sample on this computer, as a WAV the sampler reads, or null. */
export async function librarySample(sampleId: string): Promise<{ name: string; bytes: Uint8Array } | null> {
    const file = await getItemFile(sampleId);
    if (!file) return null;
    const made = await asWav(new Uint8Array(await file.arrayBuffer()), file.name);
    return typeof made === 'string' ? null : { name: made.name, bytes: made.bytes };
}

/**
 * The bytes of a sound of an old song on this computer, as a WAV, or null.
 * The old app kept a recorded take in its engine and named it by an asset
 * number; a sound brought from the library was a row of it under that
 * number, which is where its picture was looked up (`ClipView`). Nothing
 * else on this computer holds the bytes, and no path a file names is read.
 */
export async function librarySound(source: { assetId: string }): Promise<{ name: string; bytes: Uint8Array } | null> {
    return librarySample(source.assetId);
}

/** The patch's transport, with the tempo and meter its constants hold, if it has one. */
export function patchTransport(patch: CoreDoc): PatchTransport | null {
    const id = firstTransport(patch);
    if (!id) return null;
    const node = patch.nodes.get(id)!;
    const value = (port: string, fallback: number) => {
        const text = node.sets.get(port);
        if (text === undefined) return fallback;
        try {
            const read = parseConst(text);
            return read.type === 'number' ? read.value : fallback;
        } catch {
            return fallback;
        }
    };
    return { id, bpm: value('bpm', 120), perBar: value('per_bar', 4), unit: value('unit', 4) };
}

/** Make the import for the patch a binding holds: free ids, and a place beside what is there. */
export async function planImport(binding: CoreGraphBinding, json: unknown, sample: ImportOptions['sample'] = librarySample, sound: ImportOptions['sound'] = librarySound): Promise<CoreImport> {
    const model = binding.model();
    // Ids in the patch, and those edits on their way have claimed.
    const taken = new Set([...model.patch.nodes.keys(), ...model.layout.nodes.keys(), ...binding.claimed()]);
    // Where the canvas draws them: a node with no saved place stands where the page laid it out.
    const drawn = useGraphStore.getState().nodes;
    const shown = [...model.patch.nodes.keys()].map((id) => drawn.get(id)?.position ?? positionOf(model, { positions: new Map(), sets: new Map(), ui: new Map(), auto: new Map() }, id));
    const at = shown.length ? { x: Math.max(...shown.map((p) => p.x)) + 260 + GAP, y: Math.min(...shown.map((p) => p.y)) } : undefined;
    // The song the patch has, as the engine says it now: the old song joins it.
    const song = (await binding.session.loadSong()) ?? binding.session.song;
    // The engine's outputs, where it has any: an old Speaker's device comes over when it is one of them.
    const outputs = inWebCore() ? undefined : (await binding.session.devices())?.outputs.map((device) => device.name);
    const made = await importOldProject(json, model.kinds, { taken, keysTaken: keysModes(model).values(), ...(at ? { at } : {}), sample, sound, song, transport: patchTransport(model.patch), ...(outputs ? { outputs } : {}) });
    return { ...made, report: { ...made.report, beside: at !== undefined } };
}

/** What an import needs before its ops are asked for: its song as sent, and what was refused on the way. */
export interface ReadyImport {
    song: string[];
    soundsFirst: boolean;
    refused: ImportReport['refused'];
    /** Clips left out because the engine would not keep their sound's bytes, by name, with where they were. */
    lost: ImportReport['lost'];
    /** How many of the song's sounds were left out with them. */
    soundsLeft: number;
}

/**
 * Get an import's sounds ready: when its song plays sounds, their bytes are
 * kept first (the engine reads a sound's picture from its bytes, and a song
 * names only sounds it can read), then read back. A sound whose bytes the
 * engine refused is left out of the song, with its clips, and said: a clip
 * with no bytes behind it would play nothing.
 */
export async function prepareImport(binding: CoreGraphBinding, made: CoreImport): Promise<ReadyImport> {
    const session = binding.session;
    const refused: ImportReport['refused'] = [];
    const lost: ImportReport['lost'] = [];
    const soundsFirst = made.song.some((line) => SOUND_LINE.test(line));
    if (!soundsFirst) return { song: made.song, soundsFirst, refused, lost, soundsLeft: 0 };
    // Nothing names them yet, so they are kept as a library sample is (`keep`), then named.
    const failed = new Set<string>();
    for (const blob of made.blobs) {
        const answer = await session.keepBlob(blob.hash, blob.bytes);
        if (!answer.ok) {
            failed.add(blob.hash);
            refused.push({ line: `the bytes of ${blob.name}`, why: answer.reasons.join('; ') || 'the engine did not take them' });
        }
    }
    const gone = new Set<string>();
    const song = made.song.filter((line) => {
        const sound = SOUND_LINE.exec(line);
        if (sound && failed.has(sound[2]!)) {
            gone.add(sound[1]!);
            return false;
        }
        return true;
    }).filter((line) => {
        const clip = /^node (\S+) clip .*\bsource="([^"]*)"/.exec(line);
        if (clip && gone.has(clip[2]!)) {
            const name = /\bname="([^"]*)"/.exec(line)?.[1];
            lost.push({ where: `song: clip ${name ?? clip[1]}`, what: 'its sound\'s bytes were refused (see Refused), so the clip is not put in' });
            return false;
        }
        return true;
    });
    return { song: await withPictures(binding, song), soundsFirst, refused, lost, soundsLeft: gone.size };
}

/** A sound of the song, as `songOps` writes it: its name, and the hash of its bytes. */
const SOUND_LINE = /^node (\S+) audio .*\bsound=blob:([0-9a-f]{64})/;

/**
 * Apply an import to the served patch: the ops as one step of undo, then the
 * bytes the engine lacks. Resolves to the report, with what the engine refused.
 * With `ready` (from {@link prepareImport}) the ops are asked for at once, so
 * that the ids they name are reserved in the same turn they were checked in.
 */
export async function applyImport(binding: CoreGraphBinding, made: CoreImport, ready?: ReadyImport): Promise<ImportReport> {
    const session = binding.session;
    const prepared = ready ?? (await prepareImport(binding, made));
    const refusedBytes: ImportReport['refused'] = [...prepared.refused];
    const refuse = (name: string, answer: { ok: boolean; reasons: string[] }) => {
        if (!answer.ok) refusedBytes.push({ line: `the bytes of ${name}`, why: answer.reasons.join('; ') || 'the engine did not take them' });
    };
    const sendBytes = async () => {
        if (!made.blobs.length) return;
        const missing = await session.missingBlobs();
        for (const blob of made.blobs) {
            if (missing && !missing.some((m) => m.hash === blob.hash)) continue;
            refuse(blob.name, await session.sendBlob(blob.hash, blob.bytes));
        }
    };
    // The groups after the nodes they are made of: each old container, innermost first; the song last.
    const lines = [...made.patch, ...made.layout.map((line) => `layout ${line}`), ...made.groups, ...prepared.song.map((line) => `song ${line}`)];
    const refused = await binding.applyEach(lines, `Import ${made.report.name}`);
    // What came over is what the engine took: a node it refused is under Refused, not Carried.
    const notMade = new Set(refused.map(({ line }) => /^node (\S+)/.exec(line)?.[1]).filter((id): id is string => id !== undefined));
    const report: ImportReport = { ...made.report, carried: made.report.carried.filter((node) => !notMade.has(node.id)), refused: refused.map(({ line, why }) => ({ line, why })), lost: [...made.report.lost, ...prepared.lost] };
    if (report.song && (prepared.lost.length || prepared.soundsLeft)) report.song = { ...report.song, clips: report.song.clips - prepared.lost.length, sounds: Math.max(0, report.song.sounds - prepared.soundsLeft) };
    if (report.song && refused.some(({ line }) => line.startsWith('song '))) {
        const lost = new Set(refused.flatMap(({ line }) => /^song node (\S+) track\b/.exec(line)?.[1] ?? []));
        report.song = { ...report.song, tracks: report.song.tracks.filter((track) => !lost.has(track.id)) };
    }
    if (!prepared.soundsFirst) await sendBytes();
    // Where the old Speakers played, on this computer: not edits. A route
    // the engine cannot take because nothing is played is left out; one it
    // refused for another reason (its device went since it was listed) is said.
    for (const line of made.routes) {
        const answer = await session.request(line);
        const why = answer.reasons.join('; ');
        if (!answer.ok && !why.startsWith('nothing is played')) report.refused.push({ line, why: why || 'the engine did not take it' });
    }
    report.refused.push(...refusedBytes);
    if (made.blobs.length) await refreshMissing(session);
    return report;
}

/**
 * The song's sound nodes with what the engine reads of their bytes (`song
 * sound <hash>`): its frames, rate, channels and picture, which the
 * arrangement draws. A sound the engine does not answer for keeps what the
 * importer read of it.
 */
async function withPictures(binding: CoreGraphBinding, lines: readonly string[]): Promise<string[]> {
    const out: string[] = [];
    for (const line of lines) {
        const hash = /^node \S+ audio .*\bsound=blob:([0-9a-f]{64})/.exec(line)?.[1];
        if (!hash) {
            out.push(line);
            continue;
        }
        const answer = await binding.session.request(`song sound ${hash}`);
        const said = answer.ok ? answer.lines.find((l) => l.head === 'sound') : undefined;
        const facts = said ? parseSoundLine(said.rest) : null;
        if (!facts || facts.hash !== hash) {
            out.push(line);
            continue;
        }
        const kept = line.replace(/ (frames|rate|channels|peaks)=("[^"]*"|\S+)/g, '');
        out.push(`${kept} frames=${facts.frames} rate=${facts.rate} channels=${facts.channels}${facts.peaks ? ` peaks="${facts.peaks}"` : ''}`);
    }
    return out;
}

/** Read an old project and import it into the served patch. */
export async function importIntoCore(binding: CoreGraphBinding, json: unknown, sample: ImportOptions['sample'] = librarySample, sound: ImportOptions['sound'] = librarySound): Promise<ImportReport> {
    let made = await planImport(binding, json, sample, sound);
    let ready = await prepareImport(binding, made);
    // Planning waits for library samples, and getting its sounds ready for
    // the engine, while the canvas stays editable: a node added meanwhile
    // may have taken an id the plan names. Plan again then; once it is
    // clear, `applyImport` reserves its ids in the same turn, before any wait.
    for (let tries = 0; tries < 3 && idsTaken(binding, made); tries++) {
        made = await planImport(binding, json, sample, sound);
        ready = await prepareImport(binding, made);
    }
    if (idsTaken(binding, made)) throw new Error('the patch kept changing while the import was planned; import it again');
    return applyImport(binding, made, ready);
}

/**
 * Whether a node or group the plan makes has an id the patch or its layout
 * uses now, or one an edit on its way has claimed (a node being added whose
 * answer has not come), or a group a kind that is there now.
 */
function idsTaken(binding: CoreGraphBinding, made: CoreImport): boolean {
    const { patch, layout, kinds } = binding.model();
    const claimed = binding.claimed();
    return [...made.patch, ...made.groups].some((line) => {
        const group = /^group (\S+) (\S+)/.exec(line);
        const id = group?.[2] ?? /^node (\S+)/.exec(line)?.[1];
        return (id !== undefined && (patch.nodes.has(id) || layout.nodes.has(id) || claimed.has(id))) || (group !== null && kinds.has(group[1]!));
    });
}
