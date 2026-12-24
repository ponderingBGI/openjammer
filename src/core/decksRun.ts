/**
 * What a page does beside an `audio.decks`, which only mixes: the song of a
 * row that is called starts, the one that left stops once it is no longer
 * heard, and the set goes to the new song's tempo while the change hides it.
 *
 * Nothing here is on time: what is asked for waits in the engine for the
 * transport's line, or lies in a stretch where any moment does. It hears the
 * engine's own words as they come, and no frames of the page, so a pad brings
 * a song in while the page is not looked at.
 *
 * A Decks that goes with an undo, or is deleted, has nobody left to turn its
 * songs down: the one that was coming stops, and so does the one it was made
 * for, and what played before is heard alone, in its own tempo. When the undo
 * leaves the Decks and takes only the last song off it, what was in front
 * before is back on the next bar, a song as far on as if it had never stopped.
 */

import { planEdit } from '../ai/ask/patchText';
import { useCanvasNavigationStore } from '../store/canvasNavigationStore';
import { useHistoryStore, type HistoryEntry } from '../store/historyStore';
import { useLibraryStore } from '../store/libraryStore';
import { placesOnCanvas } from '../utils/canvasInSight';
import { stepBackFor } from '../utils/stepBack';
import { askNow, numberIn } from './askNow';
import { tempoIsShared } from './coreClock';
import type { CoreGraphBinding } from './coreGraph';
import type { CoreAnswer, CoreSession } from './CoreSession';
import { parseBlobRef } from './coreLive';
import { itemIdOf } from './coreLibrary';
import { findSong } from './coreSongs';
import { transportNow, transportRolling, useCoreTransport, type CoreTransportStatus } from './coreTransport';
import { AT_ONCE, BARS, behind, bringing, DECKS, DECK_ROWS, follows, glideTo, isKept, playersIn, playsAlone, rowInput, rowLevel, rowOf, startOf, tempoFor, tracksToCome, type Bringing, type DecksSaid } from './decks';
import { keptBars } from './keptName';
import { beginsSet, pressPlayer, takeTempo, type PlayerSaid } from './playerPress';
import { PLAYER } from './playsAtOnce';
import type { CoreModel } from './projection';
import { splitRef } from './protocol';
import { phraseBegins } from './songGrid';

const SPEAKER = 'audio.out';
const SAYS = ['front', 'coming', 'waiting', 'progress'] as const;
/** So long it says nothing new before it is taken to rest, in milliseconds: what it says comes in several lines. */
const RESTS = 150;
/** A node just made runs a moment after it is in the patch, in milliseconds. */
const [ASK_AGAIN, ASKED] = [40, 60];
/** How long a Decks may take to say that a row was called, in milliseconds. */
const SAID = 1000;
/** How long a song may take to be read, in milliseconds. */
const READS = 6000;

const wait = (ms: number) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** The player each Decks was made for in this visit. A redo makes the same one again. */
const madeFor = new WeakMap<CoreSession, Map<string, string>>();

/** A song that was given a row of a Decks that was there, and what was in front then. */
interface Brought {
    entry: HistoryEntry;
    player: string;
    row: number;
    from: number;
    undone: boolean;
    /** It played when an undo took it off. */
    played: boolean;
}
const brought = new WeakMap<CoreSession, Map<string, Brought[]>>();

/** The row each Decks was last asked for, and when: it says so itself only a moment later. */
const asked = new WeakMap<CoreSession, Map<string, { row: number; time: number }>>();

/** Ask a Decks for a row. */
function call(session: CoreSession, decks: string, how: 'cut' | 'go', row: number): Promise<CoreAnswer> {
    asked.set(session, new Map(asked.get(session)).set(decks, { row, time: performance.now() }));
    return session.fire(`${decks}.${how}`, row);
}

/** Whether a Decks was asked for a row, and has not said so yet. */
function isAsked(session: CoreSession, decks: string, row: number): boolean {
    const last = asked.get(session)?.get(decks);
    return last?.row === row && performance.now() - last.time < SAID;
}

/** Whether an undo took this step back; none once it is no longer in the history. */
const isUndone = (entry: HistoryEntry): boolean | null => {
    const { entries, cursor } = useHistoryStore.getState();
    const at = entries.indexOf(entry);
    return at < 0 ? null : at >= cursor;
};

const saidBy = (session: CoreSession, decks: string): DecksSaid => {
    const [front, coming, waiting, progress] = SAYS.map((port) => numberIn(session.values.get(`${decks}.${port}`)));
    return { front: front!, coming: coming!, waiting: waiting!, progress: progress! };
};

/** What sounds now by itself, of the nodes whose kind does not say so. */
async function soundingNow(session: CoreSession): Promise<Set<string>> {
    const asks = [...session.patch.nodes].flatMap(([node, { kind }]) => (kind === PLAYER ? [[node, 'playing']] : kind === 'audio.looper' ? [[node, 'layers']] : []));
    const now = await Promise.all(asks.map(async ([node, port]) => ((await askNow(session, `${node}.${port}`)) > 0 ? [node!] : [])));
    const status = await transportNow(session);
    return new Set([...now.flat(), ...tracksToCome(session.song, status?.position ?? 0, status?.loop ?? false)]);
}

/** The tempo a song was made in, set by hand or found. */
async function ownTempo(session: CoreSession, player: string): Promise<number> {
    const sets = session.patch.nodes.get(player)?.sets;
    const hash = parseBlobRef(sets?.get('song') ?? '')?.hash;
    return numberIn(sets?.get('bpm')) || (hash && (await findSong(session, hash, READS))?.bpm) || 0;
}

/** How far from half way between two beats it has to be for both sides to agree on which is nearer, in beats. */
const SURELY = 0.12;

/** Where a loop that was kept goes on, in seconds, so that at `beat` of the transport it is where what it was kept from is. */
function placeAt({ patch }: CoreSession, loop: string, beat: number, perBar: number): number {
    const sets = patch.nodes.get(loop)!.sets;
    const { hash, name } = parseBlobRef(sets.get('song')!)!;
    const began = (useLibraryStore.getState().items[itemIdOf(hash)]?.bar ?? 0) * perBar;
    const long = keptBars(name) * perBar;
    return (((((Math.round(beat) - began) % long) + long) % long) * 60) / numberIn(sets.get('bpm'));
}

/** Have a kept loop run, where it is to be heard later: nobody hears it begin. Not where an undo took it off meanwhile. */
async function runLoop(session: CoreSession, loop: string, still: () => boolean): Promise<void> {
    if ((await askNow(session, `${loop}.playing`)) > 0) return;
    const now = await surelyNow(session);
    if (!still()) return;
    if (now) void session.fire(`${loop}.seek`, placeAt(session, loop, now.position, now.meter[0]));
    await session.fire(`${loop}.play`);
}

/**
 * Where the transport is, at a moment both sides agree on which beat is the
 * nearest, for what is fired right then. On a page that is busy the answer
 * comes late and the transport is further by then, so it has to stay the
 * nearest for as long again. Else it is waited for the next one, with most of
 * a beat to spare.
 */
async function surelyNow(session: CoreSession): Promise<CoreTransportStatus | null> {
    const sent = performance.now();
    const now = await transportNow(session);
    // One that stands is on the same beat for both.
    if (now?.state !== 'playing') return now;
    const answered = performance.now();
    const beat = 60_000 / now.bpm;
    // Since the nearest beat became another one, and until it does again.
    const since = (now.position + 0.5) % 1;
    if (since > SURELY && 1 - since > SURELY + (answered - sent) / beat) return now;
    await wait((since > SURELY ? 1 + SURELY - since : SURELY - since) * beat);
    return { ...now, position: now.position + (performance.now() - answered) / beat };
}

/** Whether what is called goes on already, unheard under the loop that was kept from it: it is back on the next bar. */
const goesOn = (model: CoreModel, { decks, row }: { decks: string; row: number }, front: number, sounding: ReadonlySet<string>): boolean => {
    const from = model.patch.wires.get(`${decks}.${rowInput(row)}`);
    return Boolean(from) && playersIn(model.patch, decks, front).some((player) => isKept(model.patch, player)) && playsAlone(model, from!, sounding);
};

/**
 * Bring a song in on the next line, over so many bars or as its Decks is set:
 * into its row where it has one, else into one made for it, as one step of
 * undo. Where nothing plays that it could follow it just starts, and while the
 * transport stands it begins the set, in front. A loop that was kept comes
 * whole on the next bar, in place of what it was kept from.
 */
export async function bringIn(binding: CoreGraphBinding, player: string, bars: number | null = null): Promise<CoreAnswer> {
    const { session } = binding;
    const follow = Number(session.patch.nodes.get(player)?.sets.get('follow') ?? 1) >= 0.5;
    const kept = isKept(session.patch, player);
    const there = rowOf(session.patch, player);
    const stands = beginsSet(follow);
    const alone = async (begins?: () => void) => pressPlayer(binding, player, { bpm: await ownTempo(session, player), on: false, follow, begins });
    if (stands && !kept && !there) return alone();
    const sounding = await soundingNow(session);
    let found: Bringing | null = null;
    const answer = await binding.applyEdit((model, claimed) => {
        found = bringing(model, claimed, player, bars, sounding, (decks) => saidBy(session, decks));
        if (!found?.lines.length) return null;
        const plan = planEdit(model, claimed, found.lines.join('\n'), placesOnCanvas());
        if ('refused' in plan) {
            found = null;
            return null;
        }
        if (plan.room && useCanvasNavigationStore.getState().currentViewNodeId === null) stepBackFor(plan.room);
        return plan.lines;
    }, 'Bring in a song', there && bars === null ? { record: false, aside: true } : undefined);
    const brings = found as Bringing | null;
    if (!brings) return alone();
    if (!answer.ok) return { ok: false, lines: [], reasons: answer.reasons, gone: answer.gone };
    const { decks, row, made } = brings;
    if (made) madeFor.set(session, new Map(madeFor.get(session)).set(decks, player));
    else if (!there) {
        const { entries, cursor } = useHistoryStore.getState();
        const { front, coming } = saidBy(session, decks);
        const from = coming || front;
        const into = ` -> ${decks}.${rowInput(row)}`;
        const entry = entries.slice(0, cursor).reverse().find(({ verbs }) => verbs.some(({ domain, verb }) => domain === 'core' && verb.lines.some((line) => line.endsWith(into))));
        const all = new Map(brought.get(session));
        if (entry && from) brought.set(session, all.set(decks, [...(all.get(decks) ?? []).filter((one) => entries.includes(one.entry)), { entry, player, row, from, undone: false, played: false }]));
    }
    // It is in the patch a moment before it runs.
    for (let tries = 0; made && tries < ASKED && !(await session.watch(`${decks}.front`)).ok; tries++) await wait(ASK_AGAIN);
    // Taken back already.
    const still = () => rowOf(session.patch, player)?.row === row;
    if (!still()) return { ok: true, lines: [], reasons: [] };
    const cut = brings.cut || (bars === null && goesOn(binding.model(), brings, saidBy(session, decks).front, sounding));
    if (stands) {
        const status = await transportNow(session);
        if (kept && status) void session.fire(`${player}.seek`, placeAt(session, player, phraseBegins(status.position, status.meter[0]), status.meter[0]));
        return alone(() => void call(session, decks, 'cut', row));
    }
    if (kept) await runLoop(session, player, still);
    if (!still()) return { ok: true, lines: [], reasons: [] };
    // Together, so that both are for the same line.
    const [went, played] = await Promise.all([call(session, decks, cut ? 'cut' : 'go', row), kept ? null : session.fire(`${player}.play`)]);
    return went.ok && played ? played : went;
}

/** Bring a row in, or call off the one that waits or comes: what a press on it asks for. In front already, a song that stands begins. */
export async function callRow(binding: CoreGraphBinding, decks: string, row: number): Promise<CoreAnswer> {
    const { session } = binding;
    const { front, coming, waiting } = saidBy(session, decks);
    if ((row === waiting || row === coming) && front) return call(session, decks, 'go', front);
    const [player, ...more] = playersIn(session.patch, decks, row);
    if (player && !more.length && rowOf(session.patch, player)?.row === row
        && (row !== front || (await askNow(session, `${player}.playing`)) <= 0)) return bringIn(binding, player);
    const cut = row !== front && goesOn(binding.model(), { decks, row }, front, await soundingNow(session));
    return call(session, decks, cut ? 'cut' : 'go', row);
}

/** Press the button of a song's card: on a row of a Decks it brings that row in, or calls it off, and in front it stops the song. */
export async function pressSong(binding: CoreGraphBinding, node: string, said: PlayerSaid): Promise<CoreAnswer> {
    const { session } = binding;
    const place = rowOf(session.patch, node);
    if (!place) return isKept(session.patch, node) && !said.on ? bringIn(binding, node) : pressPlayer(binding, node, said);
    const { front, coming, waiting } = saidBy(session, place.decks);
    if (place.row === waiting || place.row === coming) return callRow(binding, place.decks, place.row);
    return place.row === front && said.on ? pressPlayer(binding, node, said) : bringIn(binding, node);
}

/** Do for every Decks of the patch what follows from what it says. */
export function attachDecks(binding: CoreGraphBinding): () => void {
    const { session, hub } = binding;
    const all = new Map<string, One>();
    let alive = true;

    class One {
        private said: DecksSaid | null = null;
        private readonly heard = new Map<string, number>();
        private readonly involved = new Set<number>();
        private readonly offs: Array<() => void>;
        private quiet: ReturnType<typeof setTimeout> | undefined;
        /** The players on the rows that wait or come. What played before the Decks was made is on its first row, and is not among them. */
        private incoming: string[] = [];
        /** The tempo before this change moved it, and one to go to once it is over. */
        private before = 0;
        private later: { row: number; go: () => void } | null = null;
        /** For each song that moved the tempo, the one before it and the one it was moved to. */
        private readonly moved = new Map<string, { from: number; to: number }>();
        /** Where each song was that stopped once it was no longer heard, in seconds, and the transport's beat and the time then. */
        private readonly rested = new Map<string, { place: number; beat: number; time: number }>();
        /** An undo took the song off the row in front: the one that comes back, and the song, which is heard until then. */
        private back: { empty: number; to: number; leaves: string | null; tempo: { from: number; to: number } | null } | null = null;
        /** The tempo that was asked for, until the patch has it. */
        private aimed: number | null = null;
        private ended = false;
        private readonly id: string;
        /** A redo brought it back. */
        private readonly again: boolean;

        constructor(id: string, edited: boolean) {
            this.id = id;
            // One that is made now is known to be made for a song only once it is there.
            this.again = edited && this.madeFor !== undefined;
            // Its card may come and go; what it says is watched all the time.
            this.offs = SAYS.map((port) => hub.subscribe(`${id}.${port}`, () => {}));
        }

        hear(port: string, value: number): void {
            this.heard.set(port, value);
            if (this.heard.size < SAYS.length) return;
            const [front, coming, waiting, progress] = SAYS.map((one) => this.heard.get(one)!) as [number, number, number, number];
            const now = { front, coming, waiting, progress };
            const was = this.said;
            this.said = now;
            const last = asked.get(session)?.get(this.id);
            if (last && [front, coming, waiting].includes(last.row)) asked.get(session)!.delete(this.id);
            const { back } = this;
            if (back && front !== back.empty && !coming && !waiting) {
                if (back.leaves) void session.fire(`${back.leaves}.stop`);
                this.back = null;
            }
            if (waiting !== was?.waiting || coming !== was.coming) {
                this.incoming = [waiting, coming].flatMap((row) => (row && !(row === 1 && this.madeFor) ? playersIn(session.patch, this.id, row) : []));
            }
            // A page that comes later finds it as it is. After a redo the song that was in front plays again, from its next line on.
            if (!was) {
                if (this.again && playersIn(session.patch, this.id, front).includes(this.madeFor!)) this.start(front);
                return;
            }
            for (const row of [was.front, was.coming, was.waiting, front, coming, waiting]) if (row) this.involved.add(row);
            const { play, lead, rests } = follows(was, now);
            if (play && play !== back?.to) this.start(play);
            if (lead) void this.lead(lead);
            if (rests) this.settle();
        }

        private start(row: number): void {
            for (const player of playersIn(session.patch, this.id, row)) {
                if (isKept(session.patch, player)) {
                    void runLoop(session, player, () => !this.ended && playersIn(session.patch, this.id, row).includes(player));
                    continue;
                }
                const start = startOf(session.patch, this.id);
                if (startOf(session.patch, player) !== start && session.values.get(`${player}.playing`) !== '1') {
                    void binding.applyEdit(() => [`set ${player}.start ${start}`], '', { record: false, aside: true });
                }
                void session.fire(`${player}.play`);
            }
        }

        /** Its lows are in: the set goes to its tempo. */
        private async lead(row: number): Promise<void> {
            const [player, ...more] = playersIn(session.patch, this.id, row);
            const view = useCoreTransport.getState();
            const { status } = view;
            // A tempo track keeps the time of a song.
            if (!status || status.map || !transportRolling(view)) return;
            if (!player || more.length) {
                // Back to a beat: in the tempo it was made in.
                if (this.before) void takeTempo(binding, this.before, { beats: this.left(status.meter[0]), aside: true });
                this.before = 0;
                this.moved.clear();
                return;
            }
            if (Number(session.patch.nodes.get(player)?.sets.get('follow') ?? 1) < 0.5) return;
            const target = tempoFor(await ownTempo(session, player), status.bpm);
            const glide = glideTo(target, status.bpm, this.left(status.meter[0]));
            if (!alive || this.ended || !glide || (this.said?.coming !== row && this.said?.front !== row)) return;
            const go = (beats: number) => {
                // The song goes along with a tempo that others share.
                if (tempoIsShared()) return;
                this.before ||= status.bpm;
                this.moved.set(player, { from: this.before, to: target });
                void takeTempo(binding, target, { beats, aside: true, given: true });
            };
            if (glide.after) this.later = { row, go: () => go(glide.beats) };
            else go(glide.beats);
        }

        /** Beats that are left of the change. */
        private left(perBar: number): number {
            const bars = Number(session.patch.nodes.get(this.id)?.sets.get('bars') ?? BARS);
            return (1 - (this.said?.progress ?? 1)) * bars * perBar;
        }

        private settle(): void {
            clearTimeout(this.quiet);
            // The next time the project is opened it begins as it is now, and so does a redo, however soon an undo came.
            const { front, coming, waiting } = this.said!;
            const first = Number(session.patch.nodes.get(this.id)?.sets.get('first') ?? 1);
            if (front && !coming && !waiting && front !== first) void binding.applyEdit(({ patch }) => (patch.nodes.has(this.id) ? [`set ${this.id}.first ${front}`] : null), '', { record: false, aside: true });
            this.quiet = setTimeout(() => {
                const { front, coming, waiting } = this.said!;
                if (coming || waiting || this.back) return;
                if (this.later?.row === front) this.later.go();
                [this.later, this.before] = [null, 0];
                const sets = session.patch.nodes.get(this.id)?.sets;
                // What a loop was kept from goes on under it, to come back to.
                if (playersIn(session.patch, this.id, front).some((player) => isKept(session.patch, player))) return;
                const heard = new Set<string>();
                const leads = (row: number) => row === front || Number(sets?.get(rowLevel(row)) ?? 0) > 0 || session.patch.wires.has(`${this.id}.${rowLevel(row)}`);
                for (const row of DECK_ROWS) if (leads(row)) for (const player of playersIn(session.patch, this.id, row)) heard.add(player);
                for (const row of this.involved) {
                    for (const player of leads(row) ? [] : playersIn(session.patch, this.id, row)) {
                        if (!heard.has(player) && !heardBeside(session, this.id, player)) void this.rest(player, row);
                    }
                }
                this.involved.clear();
            }, RESTS);
        }

        /** Stop a song nobody hears, and keep where it was. One that was called again before the engine said where stays. */
        private async rest(player: string, row: number): Promise<void> {
            const [place, now] = await Promise.all([askNow(session, `${player}.position`), transportNow(session)]);
            const { front, coming, waiting } = this.said!;
            if (this.ended || [front, coming, waiting, this.back?.to].includes(row)) return;
            if (isAsked(session, this.id, row)) {
                // Called, and not said yet. A stop now would be heard after its play. Should it not come, it is looked at again.
                this.involved.add(row);
                this.settle();
                return;
            }
            this.rested.set(player, { place, beat: now?.position ?? 0, time: performance.now() });
            void session.fire(`${player}.stop`);
        }

        /** An undo took a song off its row, or a redo put it there again. */
        stepped(one: Brought): void {
            one.undone = !one.undone;
            const { front, coming, waiting } = this.said ?? saidBy(session, this.id);
            const { back } = this;
            if (!one.undone) {
                if (back?.leaves === one.player && back.empty === one.row) {
                    // It never stopped: what was to take its place is called off.
                    this.back = null;
                    this.callOff(one.row);
                    const { node } = useCoreTransport.getState();
                    if (back.tempo && node && !tempoIsShared()) {
                        this.moved.set(one.player, back.tempo);
                        void binding.applyEdit(() => [`set ${node}.given ${back.tempo!.to}`, `set ${node}.bpm ${back.tempo!.to}`], '', { record: false, aside: true });
                    }
                    this.settle();
                } else if (one.played && !beginsSet(Number(session.patch.nodes.get(one.player)?.sets.get('follow') ?? 1) >= 0.5)) void bringIn(binding, one.player);
                return;
            }
            if (back?.to === one.row) {
                // One more step back, before the song of the first was heard, or ran.
                void session.fire(`${one.player}.stop`);
                this.takeTempoBack(one.player);
                void this.bringBack({ ...back, to: one.from }, one);
            } else if (front === one.row && !coming && !waiting) {
                const tempo = this.takeTempoBack(one.player);
                void this.bringBack({ empty: one.row, to: one.from, leaves: one.player, tempo }, one);
            } else if ([front, coming, waiting].includes(one.row)) {
                // What was in front is still heard, and another one that comes goes on.
                one.played = true;
                void session.fire(`${one.player}.stop`);
                if (coming === one.row) this.takeTempoBack(one.player);
                if (front !== one.row) this.callOff(coming && coming !== one.row ? coming : front);
            } else if (isAsked(session, this.id, one.row)) {
                one.played = true;
                void session.fire(`${one.player}.stop`);
                if (front) this.callOff(front);
            } else if (this.involved.has(one.row)) {
                // Called off a moment ago and not at rest yet: off its row nothing else would stop it.
                void session.fire(`${one.player}.stop`);
            }
        }

        /** Have a row that is in front or comes stay. Not by `go`: within one block that is heard before a `cut` asked for earlier. */
        private callOff(row: number): void {
            void session.fire(`${this.id}.cut`, row);
        }

        /** Have a row in front again on the next bar, its song as well when the set plays. */
        private async bringBack(back: NonNullable<One['back']>, one: Brought): Promise<void> {
            this.back = back;
            this.involved.add(back.to);
            const still = () => alive && !this.ended && this.back === back;
            const plays = back.leaves !== null && (await askNow(session, `${back.leaves}.playing`)) > 0;
            one.played = plays;
            if (!plays) back.leaves = null;
            if (plays) for (const player of playersIn(session.patch, this.id, back.to)) await this.resume(player, still);
            if (still()) void session.fire(`${this.id}.cut`, back.to);
        }

        /** Have a song that rests go on where it would be by now, unheard until its row is back. */
        private async resume(player: string, still: () => boolean): Promise<void> {
            if (isKept(session.patch, player)) return runLoop(session, player, still);
            const was = this.rested.get(player);
            // A stop that was just sent may not have run yet.
            if (!(was && performance.now() - was.time < RESTS) && (await askNow(session, `${player}.playing`)) > 0) return;
            const [own, long] = [await ownTempo(session, player), await askNow(session, `${player}.length`)];
            if (startOf(session.patch, player) !== AT_ONCE) await binding.applyEdit(() => [`set ${player}.start ${AT_ONCE}`], '', { record: false, aside: true });
            const now = await surelyNow(session);
            if (!still()) return;
            const sets = session.patch.nodes.get(player)?.sets;
            const set = (input: string, usual: number) => Number(sets?.get(input) ?? usual);
            if (was) {
                const follows = now && set('follow', 1) >= 0.5 && transportRolling(useCoreTransport.getState());
                const since = follows ? ((now.position - was.beat) * 60) / (tempoFor(own, now.bpm) || now.bpm) : ((performance.now() - was.time) / 1000) * set('speed', 1);
                const place = was.place + Math.max(0, since);
                void session.fire(`${player}.seek`, place < long ? place : set('repeat', 0) >= 0.5 && long > 0 ? place % long : was.place);
            }
            await session.fire(`${player}.play`);
        }

        /** The tempo a song moved is what it was. One that was set since then stays. */
        private takeTempoBack(player: string | undefined): { from: number; to: number } | null {
            const { node } = useCoreTransport.getState();
            const now = this.aimed ?? Number(node && session.patch.nodes.get(node)?.sets.get('bpm'));
            const moved = player ? this.moved.get(player) : undefined;
            const back = this.before || (moved && Math.abs(now - moved.to) < 0.001 ? moved.from : 0);
            this.before = 0;
            if (player) this.moved.delete(player);
            if (!back || tempoIsShared()) return null;
            this.aimed = back;
            void takeTempo(binding, back, { beats: 0, aside: true }).finally(() => { if (this.aimed === back) this.aimed = null; });
            return moved ? { from: back, to: moved.to } : null;
        }

        private get madeFor(): string | undefined {
            return madeFor.get(session)?.get(this.id);
        }

        end(): void {
            this.ended = true;
            clearTimeout(this.quiet);
            for (const off of this.offs) off();
        }

        /** The Decks is no longer in the patch. */
        gone(): void {
            this.end();
            for (const player of new Set([...this.incoming, this.madeFor])) if (player && session.patch.nodes.has(player)) void session.fire(`${player}.stop`);
            if (this.back?.leaves) void session.fire(`${this.back.leaves}.stop`);
            this.takeTempoBack(this.madeFor);
        }
    }

    const look = (edited: boolean) => {
        const now = new Set([...session.patch.nodes].flatMap(([id, { kind }]) => (kind === DECKS ? [id] : [])));
        for (const [id, one] of all) if (!now.has(id)) { all.delete(id); if (edited) one.gone(); else one.end(); }
        for (const id of now) if (!all.has(id)) all.set(id, new One(id, edited));
    };
    const offs = [
        session.on('loaded', () => look(false)),
        session.on('op', (op) => {
            if (op.op === 'node' || op.op === 'del' || op.op === 'kind') look(true);
            if (op.op !== 'wire' && op.op !== 'unwire') return;
            for (const [id, songs] of brought.get(session) ?? []) {
                for (const one of songs) {
                    const there = rowOf(session.patch, one.player)?.decks === id;
                    if (session.patch.nodes.has(one.player) && there === one.undone && isUndone(one.entry) === !one.undone) all.get(id)?.stepped(one);
                }
            }
        }),
        session.on('value', (ref, value) => {
            if (!all.size) return;
            const [node, port] = splitRef(ref);
            if ((SAYS as readonly string[]).includes(port)) all.get(node)?.hear(port, numberIn(value));
        }),
    ];
    look(false);
    return () => {
        alive = false;
        for (const off of offs) off();
        for (const one of all.values()) one.end();
    };
}

/** Whether a player is heard on another way than through this Decks. */
function heardBeside({ patch }: CoreSession, decks: string, player: string): boolean {
    const beside = { ...patch, wires: new Map([...patch.wires].filter(([to]) => splitRef(to)[0] !== decks)) };
    return [...patch.nodes].some(([node, { kind }]) => {
        const from = kind === SPEAKER && beside.wires.get(`${node}.audio`);
        return from && behind(beside, from).has(player);
    });
}
