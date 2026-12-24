/**
 * Keeping what was just heard: the last bars as a loop that stands on the
 * canvas and goes on in time, the last phrase as a pad to hit. Each is one step
 * of undo; the sound itself stays in the library.
 */

import { useCanvasNavigationStore } from '../store/canvasNavigationStore';
import { useGraphStore } from '../store/graphStore';
import { stepBackForCards } from '../utils/stepBack';
import type { CoreGraphBinding } from './coreGraph';
import { splitStoreId } from './coreGroups';
import { useCoreRuntime } from './coreRuntime';
import type { HeardWhat, KeptPast } from './CoreSession';
import { freePad, freeZone, padsOf, rootPort, zonePort, zonesOf, type Zone } from './coreSampler';
import { firstTransport } from './coreTransport';
import { choose, freeNear, placeNodes } from './placeNodes';
import { addNodeLines, connectLines, nodeSize } from './projection';
import { splitRef, type CoreDoc } from './protocol';

export const SPEAKER_KIND = 'audio.out';
/** How tall a speaker's card is until it is opened. */
const SPEAKER_TALL = 222;
const SAMPLER_KIND = 'audio.sampler';

/**
 * How a kept loop is played: the kind, what is set on it, and what tells it
 * the time. With no song that plays (`transport`), it goes round by itself
 * once `start` is fired. The one place that names the kind.
 */
function loopCard(constant: string, bars: number, transport: string | null) {
    return {
        kind: 'audio.sample',
        set: `sample=${constant} loop=${transport ? bars : 1}`,
        wires: transport ? [[`${transport}.bar`, 'play'], [`${transport}.playing`, 'end']] as const : [],
        start: transport ? null : 'play',
    };
}

/** The speaker a card is heard on: the first its cables lead to, else the first there is. */
export function speakerOf(patch: CoreDoc, node?: string): string | null {
    const ahead = node ? [node] : [];
    const seen = new Set(ahead);
    for (let id = ahead.shift(); id !== undefined; id = ahead.shift()) {
        if (patch.nodes.get(id)?.kind === SPEAKER_KIND) return id;
        for (const [to, from] of patch.wires) {
            const next = splitRef(to)[0];
            if (splitRef(from)[0] !== id || seen.has(next)) continue;
            seen.add(next);
            ahead.push(next);
        }
    }
    for (const [id, { kind }] of patch.nodes) if (kind === SPEAKER_KIND) return id;
    return null;
}

/** Keep `bars` whole bars, or the last phrase with none, and let them go round into the speaker they were heard on: from the next bar, or at once when no bars go by. */
export async function keepLoop(binding: CoreGraphBinding, speaker: string, bars: number): Promise<string | null> {
    const kept = await binding.session.keepPast(speaker, bars ? { bars } : 'phrase');
    if (!kept) return null;
    const { holder, local } = splitStoreId(speaker);
    const from = useGraphStore.getState().nodes.get(speaker)?.position ?? { x: 400, y: 200 };
    let id = '';
    let start: string | null = null;
    const result = await binding.applyEdit((model, claimed) => {
        const reserved = new Set(claimed);
        const card = loopCard(kept.constant, bars, bars ? firstTransport(model.patch) : null);
        start = card.start;
        const size = nodeSize(model, card.kind);
        // Before the speaker and under what else goes into it.
        const at = freeNear({ x: from.x - size.width - 40, y: from.y + SPEAKER_TALL + 40 }, size, holder);
        const made = addNodeLines(model, card.kind, at, new Map(), reserved);
        id = made.id;
        reserved.add(id);
        made.lines[0] += ` ${card.set}`;
        return [
            ...made.lines,
            ...card.wires.map(([out, port]) => `wire ${out} -> ${id}.${port}`),
            ...connectLines(model, `${id}.audio`, `${local}.audio`, reserved),
        ];
    }, 'Keep a loop', { holder });
    if (!result.ok) return null;
    const placed = holder ? `${holder}/${id}` : id;
    choose([placed], holder);
    if (useCanvasNavigationStore.getState().currentViewNodeId === holder) stepBackForCards([placed, speaker]);
    if (start) void binding.session.fire(`${placed}.${start}`);
    return placed;
}

/** The zone and the key a next pad gets, if there is room. */
function nextPad(zones: readonly Zone[], pedal: unknown, driven: Readonly<Record<string, string>>): { n: number; root: number; first: boolean } | null {
    const pads = padsOf(zones, pedal);
    // Samples spread over the keys are one instrument, and no pads.
    if (!pads.length && zones.some(({ n, constant }) => constant || driven[zonePort(n)])) return null;
    const n = freeZone(zones, driven);
    const root = freePad(pads);
    return n === null || root === undefined ? null : { n, root, first: !pads.length };
}

/** What makes a sampler's zones pads: a hit is heard to its end, and begins as sharp as it was played. */
export const AS_PADS = { attack: '0', sustain: '1', pedal: '1' };

/** Keep a stretch of what was heard and put it on the next pad of a sampler. */
export async function keepOnPad(binding: CoreGraphBinding, sampler: string, what: HeardWhat): Promise<boolean> {
    const kept = await keepFor(binding, sampler, what);
    const data = useGraphStore.getState().nodes.get(sampler)?.data as (Record<string, unknown> & { coreDriven?: Record<string, string> }) | undefined;
    // Read once the sound is there: two fingers fill two pads.
    const pad = kept && data ? nextPad(zonesOf(data), data.pedal, data.coreDriven ?? {}) : null;
    if (!kept || !pad) return false;
    return binding.setInput(sampler, zonePort(pad.n), kept.constant, 'Keep on a pad', { [rootPort(pad.n)]: String(pad.root), ...(pad.first ? AS_PADS : {}) });
}

const keepFor = (binding: CoreGraphBinding, node: string, what: HeardWhat): Promise<KeptPast | null> => {
    const speaker = speakerFor(binding, node);
    return speaker ? binding.session.keepPast(speaker, what) : Promise.resolve(null);
};

/** The speaker a card on the canvas is heard on, by the store's name for it. */
export function speakerFor(binding: CoreGraphBinding, node?: string): string | null {
    const { patch } = binding.session;
    // What is in a group is heard where the group is.
    return speakerOf(patch, node === undefined ? undefined : node.split('/')[0]);
}

const chosen = (): string[] => [...useGraphStore.getState().selectedNodeIds];

/** Keep the last bars as a loop, wherever the hands are: of the speaker that is chosen, or of the first. */
export function keepLastBars(bars: number): void {
    const { binding } = useCoreRuntime.getState();
    if (!binding) return;
    const { patch } = binding.session;
    const speaker = chosen().find((id) => patch.nodes.get(id)?.kind === SPEAKER_KIND) ?? speakerFor(binding);
    if (speaker) void keepLoop(binding, speaker, bars);
}

/** Keep the last phrase on the next empty pad, wherever the hands are: of the card that is chosen, else of any that has room, else of a new one. */
export async function keepLastPhrase(): Promise<void> {
    const { binding } = useCoreRuntime.getState();
    if (!binding) return;
    const { nodes } = useGraphStore.getState();
    const room = (id: string) => {
        const data = nodes.get(id)?.data as (Record<string, unknown> & { coreDriven?: Record<string, string> }) | undefined;
        const { holder, local } = splitStoreId(id);
        return holder === null && binding.session.patch.nodes.get(local)?.kind === SAMPLER_KIND && data && nextPad(zonesOf(data), data.pedal, data.coreDriven ?? {});
    };
    const sampler = [...chosen(), ...[...nodes.keys()].reverse()].find(room);
    if (sampler) return void keepOnPad(binding, sampler, 'phrase');
    const speaker = speakerFor(binding);
    const kept = speaker && await binding.session.keepPast(speaker, 'phrase');
    if (!kept) return;
    const at = nodes.get(speaker)?.position ?? { x: 400, y: 200 };
    const set = Object.entries({ [zonePort(1)]: kept.constant, [rootPort(1)]: '60', ...AS_PADS }).map(([port, value]) => `${port}=${value}`).join(' ');
    await placeNodes(binding, () => ({ wanted: [{ kind: SAMPLER_KIND, set, byHand: true }] }), 'Keep on a pad', { x: at.x - 340, y: at.y + 60 }, useCanvasNavigationStore.getState().currentViewNodeId);
}
