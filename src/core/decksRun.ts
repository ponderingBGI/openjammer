/**
 * What a page does beside an `audio.decks`, which only mixes: the song of a
 * row that is called starts, the one that left stops once it is no longer
 * heard, and the set goes to the new song's tempo while the change hides it.
 *
 * Nothing here is on time: what is asked for waits in the engine for the
 * transport's line, or lies in a stretch where any moment does. It hears the
 * engine's own words as they come, and no frames of the page, so a pad brings
 * a song in while the page is not looked at.
 */

import { planEdit } from '../ai/ask/patchText';
import { useCanvasNavigationStore } from '../store/canvasNavigationStore';
import { placesOnCanvas } from '../utils/canvasInSight';
import { stepBackFor } from '../utils/stepBack';
import type { CoreGraphBinding } from './coreGraph';
import type { CoreAnswer, CoreSession } from './CoreSession';
import { parseBlobRef } from './coreLive';
import { findSong } from './coreSongs';
import { transportRolling, useCoreTransport } from './coreTransport';
import { BARS, behind, bringing, DECKS, DECK_ROWS, follows, glideTo, playersIn, rowLevel, startOf, tempoFor, type Bringing, type DecksSaid } from './decks';
import { beginsSet, pressPlayer, takeTempo } from './playerPress';
import { PLAYER } from './playsAtOnce';
import { splitRef } from './protocol';

const SPEAKER = 'audio.out';
const SAYS = ['front', 'coming', 'waiting', 'progress'] as const;
/** So long it says nothing new before it is taken to rest, in milliseconds: what it says comes in several lines. */
const RESTS = 150;
/** A node just made runs a moment after it is in the patch, in milliseconds. */
const [ASK_AGAIN, ASKED] = [40, 60];
/** How long a song may take to be read, in milliseconds. */
const READS = 6000;

const wait = (ms: number) => new Promise((resolve) => { setTimeout(resolve, ms); });
const numberIn = (value: string | undefined) => Number(value ?? 0) || 0;

/** What an output says now. */
async function askNow(session: CoreSession, ref: string): Promise<number> {
    const said = await session.watch(ref);
    return numberIn(said.lines.find(({ head, rest }) => head === 'value' && rest.startsWith(`${ref} `))?.rest.split(' ')[1] ?? session.values.get(ref));
}

const saidBy = (session: CoreSession, decks: string): DecksSaid => {
    const [front, coming, waiting, progress] = SAYS.map((port) => numberIn(session.values.get(`${decks}.${port}`)));
    return { front: front!, coming: coming!, waiting: waiting!, progress: progress! };
};

/** What sounds now by itself, of the nodes whose kind does not say so. */
async function soundingNow(session: CoreSession): Promise<Set<string>> {
    const asks = [...session.patch.nodes].flatMap(([node, { kind }]) => (kind === PLAYER ? [[node, 'playing']] : kind === 'audio.looper' ? [[node, 'layers']] : []));
    const now = await Promise.all(asks.map(async ([node, port]) => ((await askNow(session, `${node}.${port}`)) > 0 ? [node!] : [])));
    const clips = [...session.song.nodes.values()].flatMap(({ kind, sets }) => (kind === 'clip' ? [(sets.get('track') ?? '').replace(/^"|"$/g, '')] : []));
    return new Set([...now.flat(), ...clips]);
}

/** The tempo a song was made in, set by hand or found. */
async function ownTempo(session: CoreSession, player: string): Promise<number> {
    const sets = session.patch.nodes.get(player)?.sets;
    const hash = parseBlobRef(sets?.get('song') ?? '')?.hash;
    return numberIn(sets?.get('bpm')) || (hash && (await findSong(session, hash, READS))?.bpm) || 0;
}

/**
 * Bring a song in over so many bars, on the next line: into its row where it
 * has one, else into one made for it, as one step of undo. Where nothing plays
 * that it could follow it just starts.
 */
export async function bringIn(binding: CoreGraphBinding, player: string, bars: number): Promise<CoreAnswer> {
    const { session } = binding;
    const follow = Number(session.patch.nodes.get(player)?.sets.get('follow') ?? 1) >= 0.5;
    const alone = async () => pressPlayer(binding, player, { bpm: await ownTempo(session, player), on: false, follow });
    if (beginsSet(follow)) return alone();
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
    }, 'Bring in a song');
    const brings = found as Bringing | null;
    if (!brings) return alone();
    if (!answer.ok) return { ok: false, lines: [], reasons: answer.reasons, gone: answer.gone };
    // Together, so that both are for the same line.
    const start = () => [session.fire(`${brings.decks}.go`, brings.row), session.fire(`${player}.play`)] as const;
    let [went, played] = start();
    for (let tries = 0; tries < ASKED; tries++) {
        const said = await went;
        if (said.ok || said.gone) break;
        await played;
        await wait(ASK_AGAIN);
        [went, played] = start();
    }
    const said = await went;
    return said.ok ? played : said;
}

/** Bring a row in, or call off the one that waits or comes: what a press on it asks for. */
export function callRow(session: CoreSession, decks: string, row: number): Promise<CoreAnswer> {
    const { front, coming, waiting } = saidBy(session, decks);
    return session.fire(`${decks}.go`, (row === waiting || row === coming) && front ? front : row);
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
        /** The tempo before this change moved it, and one to go to once it is over. */
        private before = 0;
        private later: { row: number; go: () => void } | null = null;
        private readonly id: string;

        constructor(id: string) {
            this.id = id;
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
            // A page that comes later finds it as it is.
            if (!was) return;
            for (const row of [was.front, was.coming, was.waiting, front, coming, waiting]) if (row) this.involved.add(row);
            const { play, lead, rests } = follows(was, now);
            if (play) this.start(play);
            if (lead) void this.lead(lead);
            if (rests) this.settle();
        }

        private start(row: number): void {
            for (const player of playersIn(session.patch, this.id, row)) {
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
                return;
            }
            if (Number(session.patch.nodes.get(player)?.sets.get('follow') ?? 1) < 0.5) return;
            const target = tempoFor(await ownTempo(session, player), status.bpm);
            const glide = glideTo(target, status.bpm, this.left(status.meter[0]));
            if (!alive || !glide || (this.said?.coming !== row && this.said?.front !== row)) return;
            const go = (beats: number) => {
                this.before ||= status.bpm;
                void takeTempo(binding, target, { beats, aside: true });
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
            this.quiet = setTimeout(() => {
                const { front, coming, waiting } = this.said!;
                if (coming || waiting) return;
                if (this.later?.row === front) this.later.go();
                [this.later, this.before] = [null, 0];
                const sets = session.patch.nodes.get(this.id)?.sets;
                // The next time the project is opened it begins as it is now.
                if (front && front !== Number(sets?.get('first') ?? 1)) void binding.applyEdit(({ patch }) => (patch.nodes.has(this.id) ? [`set ${this.id}.first ${front}`] : null), '', { record: false, aside: true });
                const heard = new Set<string>();
                const leads = (row: number) => row === front || Number(sets?.get(rowLevel(row)) ?? 0) > 0 || session.patch.wires.has(`${this.id}.${rowLevel(row)}`);
                for (const row of DECK_ROWS) if (leads(row)) for (const player of playersIn(session.patch, this.id, row)) heard.add(player);
                for (const row of this.involved) {
                    for (const player of leads(row) ? [] : playersIn(session.patch, this.id, row)) {
                        if (!heard.has(player) && !heardBeside(session, this.id, player)) void session.fire(`${player}.stop`);
                    }
                }
                this.involved.clear();
            }, RESTS);
        }

        end(): void {
            clearTimeout(this.quiet);
            for (const off of this.offs) off();
        }
    }

    const look = () => {
        const now = new Set([...session.patch.nodes].flatMap(([id, { kind }]) => (kind === DECKS ? [id] : [])));
        for (const [id, one] of all) if (!now.has(id)) { one.end(); all.delete(id); }
        for (const id of now) if (!all.has(id)) all.set(id, new One(id));
    };
    const offs = [
        session.on('loaded', look),
        session.on('op', (op) => { if (op.op === 'node' || op.op === 'del' || op.op === 'kind') look(); }),
        session.on('value', (ref, value) => {
            if (!all.size) return;
            const [node, port] = splitRef(ref);
            if ((SAYS as readonly string[]).includes(port)) all.get(node)?.hear(port, numberIn(value));
        }),
    ];
    look();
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
