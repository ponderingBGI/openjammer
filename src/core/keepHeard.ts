/**
 * Keeping what was just heard: the last bars as a loop that stands on the
 * canvas and goes on in time, the last phrase as a pad to hit. Each is one step
 * of undo; the sound itself stays in the library.
 */

import { useCanvasNavigationStore } from '../store/canvasNavigationStore';
import { isLooking } from '../steps/look';
import { useGraphStore } from '../store/graphStore';
import { useLibraryStore } from '../store/libraryStore';
import { stepBackForCards } from '../utils/stepBack';
import { tempoIsShared } from './coreClock';
import type { CoreGraphBinding } from './coreGraph';
import { splitStoreId } from './coreGroups';
import { useCoreRuntime } from './coreRuntime';
import { giveKeyboard } from './keyboardInHand';
import type { CoreSession, HeardWhat, KeptPast } from './CoreSession';
import { freePad, freeZone, padsOf, rootPort, zonePort, zonesOf, type Zone } from './coreSampler';
import { callBars, itemIdOf, namedKept } from './coreLibrary';
import { parseBlobRef } from './coreLive';
import { playsByItself, transportNow, transportRolling, useCoreTransport, type CoreTransportStatus } from './coreTransport';
import { tempoOfBars } from './keptName';
import { choose, freeNear, placeNodes } from './placeNodes';
import { addNodeLines, connectLines, restingSize } from './projection';
import { cutAtHits } from './sampleHits';
import { beginsSet, haveTransport, pressPlayer } from './playerPress';
import { PLAYER } from './playsAtOnce';
import { formatNumber, splitRef, type CoreDoc } from './protocol';
import { useInk } from '../song/ink';
import { roundByHand, type RoundByHand } from '../song/loopInk';

export const SPEAKER_KIND = 'audio.out';
/** How tall a speaker's card is until it is opened. */
const SPEAKER_TALL = 234;
const SAMPLER_KIND = 'audio.sampler';
/** How far from where a hand struck its first note its sound may begin, in seconds. */
const NEAR = 0.06;
/** How long after its end a stretch has surely been played, in milliseconds. */
const PLAYED = 30;

/** How a kept loop is played: bars follow the transport and come in on its bar, a phrase goes round by itself. The one place that names the kind. */
const loopCard = ({ constant, seconds }: KeptPast, bars: number) => ({
    kind: PLAYER,
    // As loud as it was heard.
    set: `song=${constant} level=1 repeat=1 ${bars ? `bpm=${formatNumber(Math.round(tempoOfBars(bars, seconds) * 1000) / 1000)} first=0` : 'start=0 follow=0'}`,
});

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

/** Keep a stretch of what a speaker played, called as it is on the shelf. */
export async function keepSound(binding: CoreGraphBinding, speaker: string, what: HeardWhat): Promise<KeptPast | null> {
    const kept = await binding.session.keepPast(speaker, what);
    return kept && { ...kept, constant: namedKept(kept.constant) };
}

/** The bar of the transport that so many bars began with which ended `ended` seconds ago, on a bar line. */
export function barKept({ state, position, bpm, meter: [beats] }: CoreTransportStatus, ended: number, bars: number): number {
    // One that stands is still in the bar that began with that line.
    const line = state === 'playing' ? Math.round((position - (ended * bpm) / 60) / beats) : Math.floor(position / beats);
    return line - bars;
}

/**
 * Say on the shelf with which bar of the transport kept bars began: there they
 * go on when they come in for what they were kept from, on whichever page.
 * The transport is asked as the engine tells of them, ahead of all that a
 * page asks to place them, so it is said by the time a loop is there.
 */
async function sayWhere(session: CoreSession, constant: string, ended: number | undefined): Promise<void> {
    const bars = Number(/:(\d+)-bars?\.wav$/.exec(constant)?.[1] ?? 0);
    const now = bars && ended !== undefined ? await transportNow(session) : null;
    if (now) useLibraryStore.getState().updateItem(itemIdOf(parseBlobRef(constant)!.hash), { bar: barKept(now, ended!, bars) });
}

/**
 * Let what was kept go round into the speaker it was heard on, and say its card. What was played
 * by hand has ended, so its loop comes in on the next bar at once; what plays
 * by itself is still heard and would be doubled, so its loop stands ready, and
 * a press on its button brings it in, in place of that (`decksRun.ts`).
 */
async function placeLoop(binding: CoreGraphBinding, speaker: string, kept: KeptPast, bars: number, set?: { lines: string[]; begins: (id: string) => void }): Promise<string | null> {
    const byHand = !(await playsByItself(binding.session));
    const from = useGraphStore.getState().nodes.get(speaker)?.position ?? { x: 400, y: 200 };
    const card = loopCard(kept, bars);
    let id = '';
    const result = await binding.applyEdit((model, claimed) => {
        const reserved = new Set(claimed);
        const size = restingSize(model, card.kind);
        // Before the speaker and under what else goes into it.
        const at = freeNear({ x: from.x - size.width - 40, y: from.y + SPEAKER_TALL + 40 }, size, null);
        const made = addNodeLines(model, card.kind, at, new Map(), reserved);
        id = made.id;
        reserved.add(id);
        made.lines[0] += ` ${card.set}`;
        return [...set?.lines ?? [], ...made.lines, ...connectLines(model, `${id}.audio`, `${speaker}.audio`, reserved)];
    }, 'Keep a loop');
    if (!result.ok) return null;
    if (set) set.begins(id);
    else if (byHand) void binding.session.fire(`${id}.press`);
    if (useCanvasNavigationStore.getState().currentViewNodeId !== null) return id;
    choose([id], null);
    stepBackForCards([id, speaker]);
    return id;
}

/** A round is played to its end, and placed: another press asks for the same one. */
let closing = false;

/**
 * Keep what was just played while the transport stood, as the loop its beat
 * makes of it, `most` bars long at the most. It begins the set: the transport
 * takes its tempo and plays with it. Resolves to whether there was such a beat.
 */
async function keepByHand(binding: CoreGraphBinding, speaker: string, most: number): Promise<boolean> {
    const rolling = () => transportRolling(useCoreTransport.getState());
    const round = rolling() ? null : roundByHand();
    if (!round) return false;
    closing = true;
    // The loop plays it from here on: the song does not as well, and a second press finds it taken.
    const taken = (looped: boolean) => { for (const phrase of round.phrases) useInk.getState().turned(phrase, { looped }); };
    taken(true);
    const id = await loopRound(binding, speaker, round, most, rolling).finally(() => { closing = false; });
    if (!id) taken(false);
    else {
        // Undo leaves it as it was played, and redo takes it again.
        let there = true;
        const off = useGraphStore.subscribe(({ nodes }) => {
            if (nodes.has(id) === there || isLooking()) return;
            there = !there;
            if (useInk.getState().phrases.some((phrase) => round.phrases.includes(phrase.id))) taken(there);
            else off();
        });
    }
    return id !== null;
}

/** Cut a round out of what the speaker played and let it go round: the loop's card, or null where it is not there to be cut. */
async function loopRound(binding: CoreGraphBinding, speaker: string, { since, bpm, beats, bars: closes, played }: RoundByHand, most: number, rolling: () => boolean): Promise<string | null> {
    const { session } = binding;
    const past = await session.past(speaker);
    if (!past) return null;
    const bar = (beats * 60 * past.rate) / bpm;
    // A bar of rest closes a round; more than that nobody played.
    const whole = closes - played > 1 ? 2 ** Math.floor(Math.log2(played)) : closes;
    const bars = Math.min(most, whole);
    // The sound says to the frame where it began, the hand only about where.
    const struck = past.to - ((performance.now() - since) / 1000) * past.rate;
    const began = past.phrase && Math.abs(past.phrase[0] - struck) < NEAR * past.rate ? past.phrase[0] : struck;
    const from = Math.round(began + ((bars === closes ? closes : played) - bars) * bar);
    const to = Math.round(from + bars * bar);
    // Bars that were counted since are what was heard last.
    if (from < past.from || past.lines.some((line) => line > began)) return null;
    // The round is played to its end.
    if (to > past.to) await new Promise((resolve) => { setTimeout(resolve, ((to - past.to) / past.rate) * 1000 + PLAYED); });
    const kept = await session.keepPast(speaker, { from, to });
    if (!kept) return null;
    callBars(kept.constant, bars, kept.seconds);
    const named = { ...kept, constant: namedKept(kept.constant) };
    // Beside what plays by now it comes in as any loop does.
    if (rolling() || await playsByItself(session)) return placeLoop(binding, speaker, named, bars);
    if (beginsSet(true)) await haveTransport();
    const { node, status } = useCoreTransport.getState();
    const before = node && session.patch.nodes.get(node)?.sets;
    // The tempo is of one step with the loop, and there at once.
    const lines = before && !status?.map && !tempoIsShared() && status?.bpm !== bpm
        ? [...(Number(before.get('ramp') ?? 0) ? [`set ${node}.ramp 0`] : []), `set ${node}.bpm ${formatNumber(bpm)}`] : [];
    return placeLoop(binding, speaker, named, bars, {
        lines,
        begins: (id) => { void pressPlayer(binding, id, { bpm: lines.length ? 0 : bpm, on: false, follow: true }); },
    });
}

/** Keep `bars` whole bars, or the last phrase with none, as a loop on the canvas. */
export async function keepLoop(binding: CoreGraphBinding, speaker: string, bars: number): Promise<void> {
    const kept = await keepSound(binding, speaker, bars ? { bars } : 'phrase');
    if (kept) await placeLoop(binding, speaker, kept, bars);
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

/** Put what was kept on the next pad of a sampler. */
async function placeOnPad(binding: CoreGraphBinding, sampler: string, { constant }: KeptPast): Promise<boolean> {
    // Read once the sound is there: two fingers fill two pads.
    const pad = nextPadOf(binding, sampler);
    if (pad === null || !await binding.setInput(sampler, zonePort(pad.n), constant, 'Keep on a pad', { [rootPort(pad.n)]: String(pad.root), ...(pad.first ? AS_PADS : {}) })) return false;
    // What was played for it is played on: the keys pitch the first sound.
    if (pad.first) giveKeyboard(binding.session, binding, { node: sampler });
    return true;
}

function nextPadOf({ session }: CoreGraphBinding, sampler: string): ReturnType<typeof nextPad> {
    const { holder, local } = splitStoreId(sampler);
    const data = useGraphStore.getState().nodes.get(sampler)?.data as (Record<string, unknown> & { coreDriven?: Record<string, string> }) | undefined;
    // One in a group is that group's own, on every card of it.
    if (!data || (holder === null && session.patch.nodes.get(local)?.kind !== SAMPLER_KIND)) return null;
    return nextPad(zonesOf(data), data.pedal, data.coreDriven ?? {});
}

/** Keep a stretch of what was heard and put it on the next pad of a sampler. */
export async function keepOnPad(binding: CoreGraphBinding, sampler: string, what: HeardWhat): Promise<boolean> {
    const speaker = speakerFor(binding, sampler);
    const kept = speaker && await keepSound(binding, speaker, what);
    return kept ? placeOnPad(binding, sampler, kept) : false;
}

/** Keep a stretch of what was heard as the one sound a card plays, cut at its hits when that is what the card does. */
export async function keepInCard(binding: CoreGraphBinding, card: string, what: HeardWhat): Promise<boolean> {
    const speaker = speakerFor(binding, card);
    const kept = speaker && await keepSound(binding, speaker, what);
    if (!kept || !await binding.setInput(card, 'sample', kept.constant, 'Keep in the card')) return false;
    await cutAtHits(binding, card);
    return true;
}

/** The speaker a card on the canvas is heard on, by the store's name for it. */
export function speakerFor(binding: CoreGraphBinding, node?: string): string | null {
    // What is in a group is heard where the group is.
    return speakerOf(binding.session.patch, node?.split('/')[0]);
}

const chosen = (): string[] => [...useGraphStore.getState().selectedNodeIds];

/** Put the last phrase on the next empty pad: of the card that is chosen, else of any that has room, else of a new one. */
async function placePhrase(binding: CoreGraphBinding, speaker: string, kept: KeptPast): Promise<void> {
    const { nodes } = useGraphStore.getState();
    const sampler = [...chosen(), ...[...nodes.keys()].reverse()].find((id) => splitStoreId(id).holder === null && nextPadOf(binding, id));
    if (sampler) return void await placeOnPad(binding, sampler, kept);
    const at = nodes.get(speaker)?.position ?? { x: 400, y: 200 };
    const set = Object.entries({ [zonePort(1)]: kept.constant, [rootPort(1)]: '60', ...AS_PADS }).map(([port, value]) => `${port}=${value}`).join(' ');
    await placeNodes(binding, () => ({ wanted: [{ kind: SAMPLER_KIND, set }] }), 'Keep on a pad', { x: at.x - 340, y: at.y + 60 }, null);
}

/** What was kept goes where a hand finds it: bars as a loop, a phrase on a pad. */
const place = (binding: CoreGraphBinding, speaker: string, kept: KeptPast, bars: number): Promise<unknown> => (bars ? placeLoop(binding, speaker, kept, bars) : placePhrase(binding, speaker, kept));

/** Keep the last bars, or with none the last phrase, wherever the hands are: of the speaker that is chosen, or of the one the chosen card is heard on. */
export async function keepLast(bars: number): Promise<void> {
    const { binding } = useCoreRuntime.getState();
    if (!binding) return;
    const { patch } = binding.session;
    const [first] = chosen();
    const speaker = chosen().find((id) => patch.nodes.get(id)?.kind === SPEAKER_KIND) ?? speakerFor(binding, first);
    if (!speaker || (bars && (closing || await keepByHand(binding, speaker, bars)))) return;
    // As many of them as were played.
    const whole = bars && ((await binding.session.past(speaker))?.whole ?? 0);
    const most = [8, 4, 2, 1].find((n) => n <= Math.min(bars, whole)) ?? 0;
    // Where there are none, what was played goes round by itself; beside a song that plays it would be out of time.
    if (bars && !most && transportRolling(useCoreTransport.getState())) return;
    const kept = await keepSound(binding, speaker, most ? { bars: most } : 'phrase');
    if (kept) await (bars ? placeLoop(binding, speaker, kept, most) : placePhrase(binding, speaker, kept));
}

/** Say where each stretch that is kept began, and place one that a press on a speaker's `keep` input asked for, from a pad, a pedal or a key: the engine has kept it already. Returns what stops listening. */
export const attachKeep = (session: CoreSession): (() => void) => session.on('recorded', (node, constant, seconds, _past, ended, bars) => {
    void sayWhere(session, constant, ended).then(() => {
        const { binding } = useCoreRuntime.getState();
        const speaker = binding && bars !== undefined && speakerFor(binding, node);
        return speaker ? place(binding, speaker, { constant: namedKept(constant), seconds }, bars!) : undefined;
    });
});
