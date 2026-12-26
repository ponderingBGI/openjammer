/**
 * From one part of the song to another while it plays, in time: "go to the
 * chorus" waits for the line `nextLine` names, and the engine jumps on its very
 * frame. "Stay here" goes round the part it is in, and once somebody stays, the
 * loop goes along to the part that comes next.
 */

import { goToSong, useSetList } from '../core/setList';
import { nextLine } from '../core/songGrid';
import { useArrangementStore } from '../store/arrangementStore';
import { partsOf, sectionSpans, type SectionSpan } from './sections';
import { arrangementLengthTicks, timebase } from './time';
import type { Location } from './types';

const song = () => useArrangementStore.getState();

const spansNow = (arrangement = song().arrangement): SectionSpan[] => {
    return arrangement ? sectionSpans(arrangement.locations ?? [], arrangementLengthTicks(arrangement)) : [];
};

export const spanAt = (tick: number): SectionSpan | undefined => spansNow().filter(({ fromTick, toTick }) => fromTick <= tick && tick < toTick).at(-1);

/** The part a jump asked for here goes to: the loop goes there with it. */
let bound: string | null = null;
/** Whether it goes round that part from then on, also when it went round none before. */
let toStay = false;

/** Go to a section: in time while the song plays (with `now` on the next bar line), at once while it stands. The tick it goes there on, or `null` when there is none. */
export function goTo(id: string, now = false): number | null {
    const { arrangement, isPlaying, loopEnabled, currentTick, seek, goOn } = song();
    const spans = spansNow();
    const span = spans.find(({ location }) => location.id === id);
    if (!arrangement || !span) return null;
    if (!isPlaying) {
        seek(span.fromTick);
        return span.fromTick;
    }
    const at = currentTick();
    const line = nextLine(at, timebase(arrangement), partsOf(arrangement, loopEnabled), now);
    bound = id;
    toStay = false;
    // Of the next song and another part of this one, what was pressed last comes.
    const { pressed } = useSetList.getState();
    if (pressed) goToSong(pressed);
    goOn(span.fromTick, line);
    return line;
}

/** What a part is called without its place in the song: "Chorus 2" and "Last Chorus" are a chorus. */
export const plainName = (name: string): string => name.replace(/^(first|second|third|last|final)\s+(?=\S)|\s*\d+$/gi, '') || name;

/** The section of that name, with its number or without: of several the next one from here, for a song goes on. */
export function sectionNamed(name: string, arrangement = song().arrangement): string | undefined {
    const said = name.trim().toLowerCase();
    const spans = spansNow(arrangement).filter(({ location }) => location.id !== undefined);
    const exact = spans.filter(({ location }) => location.name.toLowerCase() === said);
    const found = exact.length ? exact : spans.filter(({ location }) => plainName(location.name).toLowerCase() === said);
    const at = song().currentTick();
    return (found.find(({ fromTick }) => fromTick > at) ?? found[0])?.location.id;
}

/** The section somebody means who works on the song: the one it is in, when it is called that, else the next of that name. */
export function sectionMeant(name: string): SectionSpan | undefined {
    const here = spanAt(song().currentTick());
    if (here && [here.location.name, plainName(here.location.name)].includes(name)) return here;
    const id = sectionNamed(name);
    return spansNow().find(({ location }) => location.id === id);
}

/** So many sections on from here, or back: in time while the song plays. */
export function goBySections(by: number): void {
    const spans = spansNow();
    const now = song().currentTick();
    const id = spans[spans.filter(({ fromTick }) => fromTick <= now).length - 1 + by]?.location.id;
    if (id) goTo(id);
}

/** The section a button is about: its id, or as somebody writes it, by name (`last-chorus`). */
export const sectionOf = (about: string): Location | undefined => {
    const id = spansNow().some(({ location }) => location.id === about) ? about : sectionNamed(about.replaceAll('-', ' '));
    return id === undefined ? undefined : spansNow().find(({ location }) => location.id === id)?.location;
};

/** A press on a section: go there. Pressed again before it goes, it stays. */
export function goToSection(id: string): void {
    const next = song().comesNext;
    if (next && spansNow().some(({ location, fromTick }) => location.id === id && fromTick === next.toTick)) song().goOn(null);
    else goTo(id);
}

/** A press on a part's name in the song: while it plays, that is where to go. A take being recorded stays whole. */
export function goWhilePlaying(id: string): void {
    if (song().isPlaying && !song().isRecording) goToSection(id);
}

/** Whether the song goes round the part it is in. */
export function staying(): boolean {
    const { arrangement, loopEnabled, currentTick, comesNext } = song();
    const loop = arrangement?.locations?.find(({ kind }) => kind === 'loop');
    const span = spanAt(currentTick());
    return loopEnabled && !comesNext && loop !== undefined && loop.startTick === span?.fromTick && loop.endTick === span.toTick;
}

function goRound({ fromTick, toTick }: SectionSpan): void {
    const { arrangement, apply, mintId, setLoopEnabled } = song();
    const loop = arrangement?.locations?.find(({ kind }) => kind === 'loop');
    if (loop?.startTick !== fromTick || loop.endTick !== toTick) {
        apply([{ kind: 'setLoopRange', location: { id: loop?.id ?? mintId('location'), name: loop?.name ?? 'Loop', kind: 'loop', startTick: fromTick, endTick: toTick } }]);
    }
    setLoopEnabled(true);
}

/** Stay in this part, and go nowhere else. Pressed again, the song goes on. */
export function stayHere(): void {
    if (staying()) return song().setLoopEnabled(false);
    if (song().comesNext) song().goOn(null);
    const span = spanAt(song().currentTick());
    if (span) goRound(span);
}

/** Go round that part: from its beginning while the song stands, and once it is there in time while another plays. */
export function stayIn(id: string): void {
    const span = spansNow().find(({ location }) => location.id === id);
    if (!span) return;
    const { isPlaying, currentTick, comesNext, goOn } = song();
    if (isPlaying && spanAt(currentTick())?.location.id !== id) {
        goTo(id);
        toStay = true;
        return;
    }
    if (!isPlaying) goTo(id);
    else if (comesNext) goOn(null);
    goRound(span);
}

// It got there: who stayed in the part before stays in this one.
useArrangementStore.subscribe((now, before) => {
    if (!before.comesNext || now.comesNext || !bound) return;
    const span = spansNow().find(({ location }) => location.id === bound);
    bound = null;
    // Called off, it is not there.
    if ((now.loopEnabled || toStay) && span && span.fromTick <= now.playheadTick && now.playheadTick < span.toTick) goRound(span);
});
