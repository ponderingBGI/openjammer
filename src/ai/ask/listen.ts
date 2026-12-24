/**
 * What an agent is told when it looks at how the patch sounds: the engine's
 * own answers about the sound card, a node, and how loud something is.
 */

import type { CoreGraphBinding } from '../../core/coreGraph';
import { modeNode, useCoreKeys } from '../../core/coreKeys';
import { useCoreLive } from '../../core/coreLiveStore';
import { useCoreRuntime } from '../../core/coreRuntime';
import { PANEL_IN, PANEL_OUT, scopeOf, splitStoreId } from '../../core/coreGroups';
import type { CoreModel } from '../../core/projection';
import { KEYS_KIND } from '../../core/keysModes';
import { splitRef, type CoreDoc, type Kind } from '../../core/protocol';
import { useLogStore } from '../../store/logStore';
import { gatherDiagnostics } from '../../utils/diagnostics';
import type { Found } from './runTool';

export const SINK_KIND = 'audio.out';
const SCREEN_KIND = 'picture.out';
/** Below this a level counts as silence. */
const SILENCE = 1e-3;

const PROBLEM_LOGS = 20;

/** Whether a text names a node: its id as a whole word (`lp`, `lp.cutoff`, `'lp'`), not inside another (`help`, `lpf`). */
function namesNode(text: string, id: string): boolean {
    const escaped = id.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
    return new RegExp(`(^|[^A-Za-z0-9_-])${escaped}(?![A-Za-z0-9_-])`).test(text);
}

/** The engine's recent lines a person should know of: refusals, failures, problems, prints. */
function coreLogs(mentioning?: string) {
    const about = (e: { message: string; fields?: Record<string, unknown> }, id: string) => {
        // A line that says which node it is about is about that node only: `stopped: timed out` on `synth` is not about `out`.
        const node = e.fields?.node;
        if (typeof node === 'string' && node) return node === id || node.startsWith(`${id}.`) || node.startsWith(`${id}/`);
        return namesNode(e.message, id) || Object.values(e.fields ?? {}).some((v) => typeof v === 'string' && namesNode(v, id));
    };
    const entries = useLogStore.getState().entries.filter((e) => e.scope === 'core' && (!mentioning || about(e, mentioning)));
    return entries.slice(-PROBLEM_LOGS).reverse().map((e) => ({ ts: e.ts, level: e.level, message: e.message }));
}

/** Whether the letters of the computer play a keyboard: until it is switched on they are the shortcuts of the app. */
function lettersPlay(id?: string): string | undefined {
    const { modes } = useCoreKeys.getState();
    const on = modeNode();
    const [first] = id === undefined ? modes : [...modes].filter(([node]) => node === id);
    if (on !== null && (id === undefined || on === id)) return `The letters of the computer play ${on}.`;
    return first && `The letters of the computer are shortcuts now and play nothing: \`keys on ${first[0]}\` lets them play ${first[0]}, and so does ${first[1]}, its number, when the person presses it.`;
}

export async function lookAtSound(binding: CoreGraphBinding): Promise<Found> {
    const session = binding.session;
    const env = gatherDiagnostics();
    const [audio, notes, plugins, check, missing] = await Promise.all([
        session.request('audio'),
        session.request('notes'),
        session.plugins(),
        session.check(),
        session.missingBlobs(),
    ]);
    const audioLine = audio.lines.find((l) => l.head === 'audio')?.rest ?? null;
    const inputLine = audio.lines.find((l) => l.head === 'input')?.rest ?? null;
    const notesLine = notes.lines.find((l) => l.head === 'notes')?.rest ?? null;
    const midi = notes.lines.filter((l) => l.head === 'midi').map((l) => l.rest);
    const model = binding.model();
    const data = {
        status: useCoreRuntime.getState().status,
        version: env.version,
        channel: env.channel,
        platform: env.platform,
        // The device the patch plays on, as the engine says it (`audio off ...` when it plays on none).
        audio: audioLine,
        input: inputLine,
        notes: notesLine,
        midiInputs: midi,
        computerKeys: lettersPlay() ?? null,
        plugins: plugins?.plugins ?? null,
        latencyFrames: plugins?.latency ?? null,
        // `ok` when the patch file and the kinds on disk are what runs.
        filesInUse: check.ok,
        filesProblems: check.reasons,
        missingBlobs: missing?.map((m) => `${m.hash}${m.name ? `:${m.name}` : ''}`) ?? null,
        nodes: model.patch.nodes.size,
        unknownKinds: [...new Set([...model.patch.nodes.values()].map((n) => n.kind).filter((k) => !model.kinds.has(k)))],
        recentEngineLines: coreLogs(),
    };
    const sound = audioLine === null ? 'the engine did not say how it plays' : audioLine.startsWith('off') ? 'it plays on no sound card' : `it plays: ${audioLine.split(' played=')[0]}`;
    return { ok: true, summary: `OpenJammer ${env.version} on the core (${data.status}); ${sound}${check.ok ? '' : '; the files on disk are not what runs'}.`, data };
}

/** The level a node is at, for `g/lp` the inside of `g`: an empty one when there is no such group. */
export function levelOf(binding: CoreGraphBinding, nodeId: string) {
    const { holder, local } = splitStoreId(nodeId);
    const root = binding.model();
    const level = scopeOf(root, binding.session.insides, holder);
    return { holder, local, prefix: level?.prefix ?? '', group: root.kinds.get(level?.kind ?? ''), model: level?.model ?? { ...root, patch: { ...root.patch, nodes: new Map(), wires: new Map() } } };
}

/** Which output an input hears, by the name the engine runs it under: out of the group it is in and into the group it comes from. */
function sourceOf(root: CoreModel, insides: Parameters<typeof scopeOf>[1], nodeId: string, input: string): string | undefined {
    const { holder, local } = splitStoreId(nodeId);
    const level = scopeOf(root, insides, holder);
    let ref = level?.model.patch.wires.get(`${local}.${input}`);
    if (!ref || !level) {
        const port = root.kinds.get(level?.kind ?? '')?.in.find(({ inside }) => inside?.includes(`${local}.${input}`));
        return port && holder !== null ? sourceOf(root, insides, holder, port.name) : undefined;
    }
    let { prefix } = level;
    for (let patch: CoreDoc | undefined = level.model.patch; patch; ) {
        const [id, output] = splitRef(ref);
        const kind: string = patch.nodes.get(id)?.kind ?? '';
        const lead = root.kinds.get(kind)?.out.find(({ name }) => name === output)?.inside?.[0];
        patch = insides.get(kind)?.patch;
        if (!lead || !patch) break;
        prefix += `${id}/`;
        ref = lead;
    }
    return prefix + ref;
}

/** One node: what it is set to and wired to, what the engine said of it, and how loud it is. */
export async function lookAtNode(binding: CoreGraphBinding, nodeId: string): Promise<Found> {
    const { model, prefix, local, group } = levelOf(binding, nodeId);
    const node = model.patch.nodes.get(local);
    if (!node) return { ok: false, summary: `There is no node ${nodeId || '(say which with `of`)'}.` };
    const kind = model.kinds.get(node.kind);
    const wiredIn: Record<string, string> = {};
    const wiredOut: string[] = [];
    for (const [to, from] of model.patch.wires) {
        if (splitRef(to)[0] === local) wiredIn[splitRef(to)[1]] = prefix + from;
        if (splitRef(from)[0] === local) wiredOut.push(`${splitRef(from)[1]} -> ${prefix}${to}`);
    }
    // The group's own ports lead to it too.
    for (const port of group?.in ?? []) for (const lead of port.inside ?? []) if (splitRef(lead)[0] === local) wiredIn[splitRef(lead)[1]] = `${prefix}${PANEL_IN}.${port.name}`;
    for (const port of group?.out ?? []) for (const lead of port.inside ?? []) if (splitRef(lead)[0] === local) wiredOut.push(`${splitRef(lead)[1]} -> ${prefix}${PANEL_OUT}.${port.name}`);
    const picture = node.kind === SCREEN_KIND ? (sourceOf(binding.model(), binding.session.insides, nodeId, 'picture') ?? '') : kind?.out.find((port) => port.type === 'picture' && port.flow === 'value')?.name;
    const shows = picture === undefined ? null : seen(binding, nodeId, node.kind === SCREEN_KIND ? picture : `${nodeId}.${picture}`);
    const reads = await readings(binding, nodeId, kind);
    const [heard, plugins] = await Promise.all([shows ?? level(binding, nodeId, reads), kind?.plugin ? binding.session.plugins() : null]);
    const recentLogs = coreLogs(nodeId);
    const failed = recentLogs.some((l) => /fail|stopped|silenced|crash/i.test(l.message));
    const data = {
        kind: node.kind,
        // Not among the engine's kinds: its add-on or its file is missing here.
        ...(kind ? {} : { unknownKind: true }),
        values: Object.fromEntries(node.sets),
        inputs: kind?.in.map((port) => port.name) ?? [],
        outputs: kind?.out.map((port) => port.name) ?? [],
        wiredIn,
        wiredOut,
        // What its number outputs say now: whether a looper records, the note of a tuner.
        reads,
        peak: heard.peak,
        ...(node.kind === KEYS_KIND && { computerKeys: lettersPlay(nodeId) }),
        plugin: plugins?.plugins.find((p) => p.node === nodeId) ?? null,
        failed,
        recentLogs,
    };
    return { ok: true, summary: `${heard.summary}${failed ? ' The engine reported it failing.' : ''}`, data };
}

function reaches(wires: ReadonlyMap<string, string>, from: string, found: (id: string) => boolean): boolean {
    const seen = new Set<string>();
    const stack = [from];
    while (stack.length) {
        const at = stack.pop()!;
        if (seen.has(at)) continue;
        seen.add(at);
        for (const [to, source] of wires) {
            if (splitRef(source)[0] !== at) continue;
            const next = splitRef(to)[0];
            if (found(next)) return true;
            stack.push(next);
        }
    }
    return false;
}

/** The meters an `audio.out` has, loudest first. */
const OUT_METERS = ['peak_left', 'peak_right'];
/** Value outputs that say how loud something is, in the order they are looked for. */
const LEVEL_OUTPUTS = ['peak', 'level', 'rms', 'value'];
/** Its `level` is how loud the sound coming in is, and says nothing of the loop. */
const LOOPER_KIND = 'audio.looper';

/** Read a value output once: what a watch already holds, else a `watch` and an `unwatch`. */
export async function readValue(binding: CoreGraphBinding, ref: string): Promise<string | null> {
    const session = binding.session;
    // A face watches it already: read what it holds, and leave its watch alone.
    if (session.watched.has(ref)) return session.values.get(ref) ?? null;
    const answer = await session.request(`watch ${ref}`);
    // A face may have started watching it meanwhile: its watch is the same, so it stays.
    if (!session.watched.has(ref)) void session.request(`unwatch ${ref}`);
    if (!answer.ok) throw new Error(answer.reasons.join('; ') || `${ref} cannot be watched`);
    const line = answer.lines.find((l) => l.head === 'value' && l.rest.startsWith(`${ref} `));
    return line ? line.rest.slice(ref.length + 1) : null;
}

/** What each number output of a node says now, without those that say nothing. */
async function readings(binding: CoreGraphBinding, nodeId: string, kind: Kind | undefined): Promise<Record<string, string>> {
    const says = (kind?.out ?? []).filter((port) => port.flow === 'value' && port.type === 'number');
    // One that cannot be read leaves the others to be told.
    const read = await Promise.all(says.map(async ({ name }) => [name, await readValue(binding, `${nodeId}.${name}`).catch(() => null)] as const));
    // A sound that has faded out leaves a number with forty zeros.
    const short = (value: string) => (value.trim() && Number.isFinite(Number(value)) ? String(Number(Number(value).toFixed(4))) : value);
    return Object.fromEntries(read.flatMap(([name, value]) => (value === null ? [] : [[name, short(value)]])));
}

/** The numbers a node gives now, in words, and nothing for a node that gives none. */
export async function saysNow(binding: CoreGraphBinding, nodeId: string): Promise<string> {
    const { model, local } = levelOf(binding, nodeId);
    const reads = Object.entries(await readings(binding, nodeId, model.kinds.get(model.patch.nodes.get(local)?.kind ?? '')));
    return reads.length ? `${nodeId} reads ${reads.map(([name, value]) => `${name} ${value}`).join(', ')}.` : '';
}

/** Whether a picture can be seen at a node: the one it makes, or the one a screen is wired to. */
async function seen(binding: CoreGraphBinding, nodeId: string, ref: string): Promise<{ summary: string; peak: null; hidden?: true }> {
    const says = (summary: string) => ({ summary, peak: null });
    if (!ref) return says(`${nodeId} shows nothing: no picture is wired to it.`);
    const answer = await binding.session.request(`pixels ${ref} 8`);
    const size = answer.lines.find((line) => line.head === 'pixels')?.rest.split(' ')[1];
    if (!answer.ok || !size) return { ...says(`${nodeId} shows no picture here, the person sees an empty frame: ${answer.reasons.join('; ') || 'the engine did not say why'}. Tell them so.`), hidden: true };
    return says(size === '0x0' ? `${nodeId} holds no picture yet: look again.` : `${nodeId} shows a picture.`);
}

/**
 * Says which screens of those `among` show an empty frame. `groups` is what an
 * edit left inside groups, which the page may not have read yet. A picture that
 * is not there yet is no fault: right after an edit most are still being made.
 */
export async function unseen(binding: CoreGraphBinding, among: readonly string[], groups: ReadonlyMap<string, { kind: Kind; patch: CoreDoc }> = new Map()): Promise<string> {
    const model = binding.model();
    const root = { ...model, kinds: new Map([...model.kinds, ...[...groups].map(([id, { kind }]) => [id, kind] as const)]) };
    const insides = new Map(binding.session.insides);
    for (const [id, { patch }] of groups) insides.set(id, { layout: { nodes: new Map(), wires: new Map() }, ...insides.get(id), patch });
    const looks = await Promise.all(among.map(async (id) => {
        const { holder, local } = splitStoreId(id);
        if (scopeOf(root, insides, holder)?.model.patch.nodes.get(local)?.kind !== SCREEN_KIND) return null;
        const source = sourceOf(root, insides, id, 'picture');
        return source ? seen(binding, id, source) : null;
    }));
    return looks.flatMap((look) => (look?.hidden ? [` ${look.summary}`] : [])).join('');
}

/**
 * How loud a node is: an `audio.out` by its peak meters, another node by a
 * level output of its own, or by the meters of the `audio.out` its sound
 * reaches (`via`).
 */
async function level(binding: CoreGraphBinding, nodeId: string, reads: Readonly<Record<string, string>>): Promise<{ summary: string; peak: number | null }> {
    const { holder, model, local } = levelOf(binding, nodeId);
    const node = model.patch.nodes.get(local);
    const kind = node ? model.kinds.get(node.kind) : undefined;
    if (!node || !kind) return { summary: `No node ${nodeId} is in the patch.`, peak: null };
    let refs: string[];
    let via: string | undefined;
    const sounds = node.kind === SINK_KIND || kind.out.some((p) => p.flow === 'stream' && p.type === 'audio');
    if (node.kind === SINK_KIND) {
        refs = OUT_METERS.map((m) => `${nodeId}.${m}`);
    } else {
        const own = node.kind === LOOPER_KIND ? undefined : LEVEL_OUTPUTS.find((name) => kind.out.some((p) => p.name === name && p.flow === 'value' && p.type === 'number'));
        const out = own ? undefined : [...model.patch.nodes].find(([id, n]) => n.kind === SINK_KIND && reaches(model.patch.wires, nodeId, (at) => at === id))?.[0];
        if (own) refs = [`${nodeId}.${own}`];
        // What a node inside a group gives is heard where the group is.
        else if (holder !== null) return level(binding, holder, reads);
        else if (out) {
            via = out;
            refs = OUT_METERS.map((m) => `${out}.${m}`);
        } else if (!sounds) {
            // It listens and says something: a tuner, an analyser.
            const read = Object.entries(reads).map(([name, value]) => `${name} ${value}`);
            return { summary: read.length ? `${nodeId} makes no sound, it reads ${read.join(', ')}.` : `${nodeId} makes no sound, so there is nothing to measure.`, peak: null };
        } else {
            return { summary: `${nodeId} has no level output and reaches no ${SINK_KIND}, so there is nothing to measure: wire its sound to one.`, peak: null };
        }
    }
    const read = await Promise.all(refs.map((ref) => readValue(binding, ref)));
    // No reading is no number, not a zero.
    const numbers = read.filter((v): v is string => v !== null && v.trim() !== '').map(Number).filter((n) => Number.isFinite(n));
    const peak = numbers.length ? Math.max(0, ...numbers.map(Math.abs)) : null;
    const hasSignal = peak !== null && peak > SILENCE;
    const at = via ? ` (at ${via}, the ${SINK_KIND} it reaches)` : '';
    const summary = peak === null
        ? `No reading from ${refs.join(', ')}.`
        : useCoreLive.getState().audio?.muted
          ? `The sound is stopped, so nobody hears it: \`transport\` with do "play" gives it back. ${nodeId} reads ${peak.toFixed(3)}${at}.`
          : hasSignal
            ? `${nodeId} reads ${peak.toFixed(3)}${at}: ${via ? 'there is sound there, whether it comes from this node or not (look at `mix` tells who plays)' : sounds ? 'it is making sound' : 'it is running'}.`
            : `${nodeId} reads ~0${at} right now: silent, or between notes; look again.`;
    return { summary, peak };
}

