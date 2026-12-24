/**
 * How loud everything is beside everything else, at one look: a few seconds of
 * what every node gives out, taken from the engine as it plays and measured as
 * the ear hears it.
 */

import { afterStrip, backstage, isGroupNode, seenCables } from '../../core/backstage';
import type { CoreGraphBinding } from '../../core/coreGraph';
import { useCoreLive } from '../../core/coreLiveStore';
import { transportRolling, useCoreTransport } from '../../core/coreTransport';
import type { CoreSession } from '../../core/CoreSession';
import { splitRef } from '../../core/protocol';
import { Loudness } from '../../core/loudness';
import { levelOf, readValue, SINK_KIND } from './listen';
import type { Found } from './runTool';

/** How long is listened: two bars at an even pace. */
const SECONDS = 4;
/** After so long with no sound at all, and no song that plays, there is nothing to wait for. */
const NOTHING = 0.5;
/** How often the engine is asked. It hands out little at a time, so that it never holds up the sound. */
const EVERY_MS = 100;
/** A sound of one side comes out of both speakers. */
const BOTH_SIDES = 10 * Math.log10(2);

const songPlays = () => transportRolling(useCoreTransport.getState());

/** Listens to the outputs `refs` together. One that carries no sound is left out. */
async function hear(session: Pick<CoreSession, 'tap'>, refs: ReadonlySet<string>, seconds: number): Promise<Map<string, Loudness>> {
    const heard = new Map<string, Loudness>();
    const next = new Map<string, number>();
    const left = new Set(refs);
    const until = performance.now() + seconds * 1500;
    for (let taken = 0; left.size && taken < seconds && performance.now() < until; ) {
        // One after the other: all at once would be one long wait for the sound.
        for (const ref of left) {
            const piece = await session.tap(ref, next.get(ref));
            if (!piece) {
                left.delete(ref);
                continue;
            }
            const loudness = heard.get(ref) ?? new Loudness(piece.rate, piece.channels);
            heard.set(ref, loudness);
            // An edit meanwhile may have made two sides of one.
            if (loudness.channels === piece.channels) loudness.push(piece.samples);
            next.set(ref, piece.frame + piece.samples.length / piece.channels);
            taken = Math.max(taken, loudness.seconds);
        }
        if (taken > NOTHING && !songPlays() && [...heard.values()].every(({ peak }) => peak < 1e-4)) break;
        if (taken < seconds) await new Promise((resolve) => setTimeout(resolve, EVERY_MS));
    }
    return heard;
}

export async function lookAtMix(binding: CoreGraphBinding, group: string, seconds = SECONDS): Promise<Found> {
    const { model, prefix, group: around } = levelOf(binding, group ? `${group}/` : '');
    const { patch, kinds } = model;
    if (group && !prefix) return { ok: false, summary: `There is no group ${group}: leave \`of\` out to hear all of it.` };
    const hidden = backstage(patch, model.layout);
    const wired = new Set(patch.wires.values());
    // What a speaker hears as it is, or what a group gives out: that is what a mix is balanced by.
    const mixed = new Set(prefix ? around?.out.flatMap(({ inside }) => inside ?? []) : [...seenCables(patch).values()].flatMap(({ from, to }) => (patch.nodes.get(splitRef(to)[0])?.kind === SINK_KIND ? [from] : [])));
    const rows: Array<{ name: string; ref: string; mixed: boolean; sink?: { volume: number } }> = [];
    for (const [id, node] of patch.nodes) {
        if (hidden.has(id) && !isGroupNode(patch, id)) continue;
        if (node.kind === SINK_KIND) {
            const ref = patch.wires.get(`${id}.audio`);
            if (!ref) continue;
            const set = async (input: string, otherwise: number) => {
                const by = patch.wires.get(`${id}.${input}`);
                return Number((by ? await readValue(binding, prefix + by) : node.sets.get(input)) ?? otherwise);
            };
            const [volume, mute] = await Promise.all([set('volume', 1), set('mute', 0)]);
            rows.push({ name: prefix + id, ref: prefix + ref, mixed: false, sink: { volume: mute >= 0.5 ? 0 : volume } });
            continue;
        }
        const outs = (kinds.get(node.kind)?.out ?? []).filter(({ name, type, flow }) => type === 'audio' && flow === 'stream' && (prefix || wired.has(`${id}.${name}`)));
        for (const { name } of outs) rows.push({ name: prefix + (outs.length > 1 ? `${id}.${name}` : id), ref: prefix + afterStrip(patch, `${id}.${name}`), mixed: mixed.has(`${id}.${name}`) || isGroupNode(patch, id) });
    }
    if (!rows.length) return { ok: true, summary: 'Nothing here makes a sound that goes anywhere.' };
    const heard = await hear(binding.session, new Set(rows.map(({ ref }) => ref)), seconds);
    const measured = rows.flatMap(({ name, ref, mixed, sink }) => {
        const loudness = heard.get(ref);
        if (!loudness) return [];
        const turned = 20 * Math.log10(sink?.volume ?? 1);
        const lufs = loudness.lufs;
        return [{ name, mixed, sink: Boolean(sink), lufs: lufs === null ? -Infinity : lufs + turned + (loudness.channels === 1 ? BOTH_SIDES : 0), peak: 20 * Math.log10(loudness.peak) + turned }];
    });
    const loud = measured.filter(({ lufs }) => lufs > -Infinity).sort((a, b) => b.lufs - a.lufs);
    const said = (some: typeof loud) => some.map(({ name, lufs, peak }) => `${name} ${lufs.toFixed(1)}, peak ${peak.toFixed(1)}`);
    const all = loud.filter(({ sink }) => sink);
    const into = said(loud.filter((one) => one.mixed));
    const before = said(loud.filter((one) => !one.mixed && !one.sink));
    const silent = measured.filter(({ lufs }) => lufs === -Infinity).map(({ name }) => name);
    const stopped = useCoreLive.getState().audio?.muted
        ? 'The sound is stopped, so nobody hears it: `transport` with do "play" gives it back.'
        : silent.length && !songPlays() ? 'The song stands still: play it, then look again, to hear what it plays.' : '';
    const took = Math.max(0, ...[...heard.values()].map((loudness) => loudness.seconds));
    return {
        ok: true,
        summary: [
            loud.length ? `${took.toFixed(1)} seconds of what sounds now: how loud each is to the ear, in LUFS, and its peak in dB, both after its track's volume.` : `Nothing sounded for ${took.toFixed(1)} seconds.`,
            ...said(all).map((line, at) => `${line} (all that comes out there${all[at]!.peak > 0 ? ', too loud: it is cut off above 0' : ''})`),
            ...(into.length ? ['What goes into it, the loudest first:', ...into] : []),
            ...(before.length ? ['On the way there, before what it is wired through:', ...before] : []),
            silent.length ? `Silent meanwhile: ${silent.join(', ')}.` : '',
            stopped,
        ].filter(Boolean).join('\n'),
    };
}
