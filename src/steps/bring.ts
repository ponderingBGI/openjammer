/**
 * What another moment of the project had that it does not have now, and
 * taking some of it into the project as it is, with everything else left as
 * it is.
 */

import { afterStrip, backstage, throughCables, throughTrack, TRACK_KIND } from '../core/backstage';
import { connectLines } from '../core/projection';
import { sameConst, splitRef, unquoteText, type CoreDoc, type CoreNode, type Kind } from '../core/protocol';
import { fork, take, type State } from './state';

/** How something of a moment stands to the project now. */
export type Standing = 'same' | 'other' | 'gone';

/** What is asked for: cards and things of the song by their ids, cables by the input they lead to. */
export interface Wanted {
    cards?: Iterable<string>;
    cables?: Iterable<string>;
    song?: Iterable<string>;
}

const alike = (a: CoreNode, b: CoreNode, pass: ReadonlySet<string> = new Set()): boolean => {
    const ports = new Set([...a.sets.keys(), ...b.sets.keys()]);
    return a.kind === b.kind && [...ports].every((port) => pass.has(port) || sameConst(a.sets.get(port), b.sets.get(port)));
};

/** What a node of the song belongs to, by each of the ways it may (`clip` on a `track`, `note` of a `midi`). */
const up = (node: CoreNode): string[] => ['of', 'track', 'source'].flatMap((port) => {
    const value = node.sets.get(port);
    return value === undefined ? [] : [unquoteText(value)];
});

/** Whether `node` is a clip that plays the source `id`. */
const isPlayedBy = (node: CoreNode, id: string): boolean => node.kind === 'clip' && node.sets.has('source') && unquoteText(node.sets.get('source')!) === id;

/** The nodes of a song by what they belong to. */
function under(song: CoreDoc): Map<string, string[]> {
    const all = new Map<string, string[]>();
    for (const [id, node] of song.nodes) for (const of of up(node)) {
        const had = all.get(of);
        if (had) had.push(id);
        else all.set(of, [id]);
    }
    return all;
}

/** Where a track stands in the list is no difference to bring back. */
const PLACE_IN_LIST: ReadonlySet<string> = new Set(['order']);

/** How each card, cable, track and clip of the moment `then` stands to `now`. */
export function standings(now: State, then: State): { cards: Map<string, Standing>; cables: Map<string, Standing>; song: Map<string, Standing> } {
    const cards = new Map<string, Standing>();
    for (const [id, node] of then.patch.nodes) {
        const is = now.patch.nodes.get(id);
        const [had, has] = [then.insides.get(node.kind), now.insides.get(node.kind)];
        const inside = !had || !has || (sameDoc(had.patch, has.patch) && [...had.ports].every(([port, line]) => has.ports.get(port) === line) && had.ports.size === has.ports.size);
        cards.set(id, !is ? 'gone' : alike(node, is) && inside ? 'same' : 'other');
    }
    const cables = new Map<string, Standing>();
    for (const [to, from] of then.patch.wires) cables.set(to, now.patch.wires.get(to) === from ? 'same' : 'gone');
    const song = new Map<string, Standing>();
    const [children, childrenNow] = [under(then.song), under(now.song)];
    for (const [id, node] of then.song.nodes) {
        if (node.kind !== 'clip' && node.kind !== 'track') continue;
        const is = now.song.nodes.get(id);
        const source = node.sets.get('source');
        const notes = (state: State, by: Map<string, string[]>) => (source === undefined ? [] : (by.get(unquoteText(source)) ?? []).flatMap((child) => {
            const one = state.song.nodes.get(child)!;
            return one.kind === 'clip' ? [] : [[child, one] as const];
        }));
        const same = () => {
            if (!alike(node, is!, PLACE_IN_LIST)) return false;
            const [had, has] = [notes(then, children), new Map(notes(now, childrenNow))];
            // What it plays: its tempo and the like are the source's.
            const [plays, playsNow] = [then, now].map((state) => (source === undefined ? undefined : state.song.nodes.get(unquoteText(source))));
            if (plays && !(playsNow && alike(plays, playsNow))) return false;
            return had.length === has.size && had.every(([child, one]) => has.has(child) && alike(one, has.get(child)!));
        };
        song.set(id, !is ? 'gone' : same() ? 'same' : 'other');
    }
    return { cards, cables, song };
}

function sameDoc(a: CoreDoc, b: CoreDoc): boolean {
    return a.nodes.size === b.nodes.size && a.wires.size === b.wires.size
        && [...a.nodes].every(([id, node]) => b.nodes.has(id) && alike(node, b.nodes.get(id)!))
        && [...a.wires].every(([to, from]) => b.wires.get(to) === from);
}

/** The project as it is now with what is wanted from another moment in it. */
export function bring(now: State, then: State, wanted: Wanted, kinds: ReadonlyMap<string, Kind>): State {
    const target = fork(now);
    const cards = new Set([...(wanted.cards ?? [])].filter((id) => then.patch.nodes.has(id)));

    // ---- the song: what is asked for, what it hangs on, and what hangs on it
    const children = under(then.song);
    const songs = new Set<string>();
    const down = (id: string) => {
        if (songs.has(id)) return;
        songs.add(id);
        const node = then.song.nodes.get(id)!;
        // The other clips that play the same source stay as they are.
        for (const child of children.get(id) ?? []) if (!isPlayedBy(then.song.nodes.get(child)!, id)) down(child);
        for (const above of up(node)) {
            if (!then.song.nodes.has(above) || songs.has(above)) continue;
            // Its notes are the clip's own; a track that is still there stays as it is now.
            if (then.song.nodes.get(above)!.kind !== 'track') down(above);
            else if (!now.song.nodes.has(above)) alone(above);
        }
    };
    /** A track a clip needs comes back without the other clips it had. */
    const alone = (id: string) => {
        songs.add(id);
        for (const above of up(then.song.nodes.get(id)!)) if (then.song.nodes.has(above) && !now.song.nodes.has(above) && !songs.has(above)) alone(above);
    };
    for (const id of wanted.song ?? []) if (then.song.nodes.has(id)) down(id);
    const childrenNow = under(now.song);
    for (const id of songs) {
        const node = then.song.nodes.get(id)!;
        // Notes written since go: the clip is what it was.
        if (node.kind === 'midi') for (const child of childrenNow.get(id) ?? []) if (now.song.nodes.get(child)!.kind !== 'clip' && !then.song.nodes.has(child)) target.song.nodes.delete(child);
        // A track that is still there keeps its place in the list.
        const order = node.kind === 'track' ? now.song.nodes.get(id)?.sets.get('order') : undefined;
        target.song.nodes.set(id, order === undefined ? node : { ...node, sets: new Map([...node.sets, ['order', order]]) });
        // A track plays through a node of the patch by its name.
        if (node.kind === 'track' && then.patch.nodes.get(id)?.kind === TRACK_KIND && !now.patch.nodes.has(id)) cards.add(id);
    }

    // ---- the patch: a card comes with what stands behind it, a track with what it plays through
    const hidden = backstage(then.patch, then.layout, then.song);
    const missing = (id: string) => then.patch.nodes.has(id) && !now.patch.nodes.has(id);
    const wires = [...then.patch.wires].map(([to, from]) => ({ to, from, ends: [splitRef(from)[0], splitRef(to)[0]] as const }));
    for (let grown = true; grown;) {
        grown = false;
        for (const { ends: [from, to] } of wires) {
            const come = (id: string, by: string) => {
                if (cards.has(id) || !cards.has(by) || !missing(id) || !missing(by)) return;
                if (!hidden.has(id) && !(id === to && [...songs].some((track) => then.song.nodes.get(track)!.kind === 'track' && cards.has(track)))) return;
                cards.add(id);
                grown = true;
            };
            come(from, to);
            come(to, from);
        }
    }
    const back = new Set([...cards].filter(missing));
    for (const id of cards) {
        const node = then.patch.nodes.get(id)!;
        target.patch.nodes.set(id, node);
        const inside = then.insides.get(node.kind);
        if (inside) target.insides.set(node.kind, inside);
        const place = then.layout.nodes.get(id);
        if (place && !now.layout.nodes.has(id)) target.layout.nodes.set(id, place);
    }

    // ---- the cables
    const feeds = new Set(wires.filter(({ ends: [, to] }) => back.has(to)).map(({ from }) => from));
    const later: Array<{ from: string; to: string }> = [];
    for (const { to, from, ends } of wires) {
        if (!ends.some((end) => back.has(end))) continue;
        if (!ends.every((end) => target.patch.nodes.has(end))) continue;
        const is = target.patch.wires.get(to);
        // An input that is free, of the card itself, or that was joined past the card when it went.
        if (is === undefined || back.has(ends[1]) || feeds.has(is)) target.patch.wires.set(to, from);
        else if (is !== from) later.push({ from, to });
    }
    const seen = new Map(throughCables(then.patch, hidden).map((cable) => [cable.id, cable]));
    for (const id of wanted.cables ?? []) {
        const from = then.patch.wires.get(id);
        if (from === undefined || target.patch.wires.get(id) === from) continue;
        if (!target.patch.wires.has(id) && [from, id].every((ref) => target.patch.nodes.has(splitRef(ref)[0]))) target.patch.wires.set(id, from);
        else {
            // What added it to others went with it, or something else plays there: it is pulled again, from card to card.
            const cable = seen.get(id) ?? { from, to: id };
            if ([cable.from, cable.to].every((ref) => target.patch.nodes.has(splitRef(ref)[0]))) later.push({ from: afterStrip(target.patch, cable.from), to: throughTrack(target.patch, cable.to) });
        }
    }
    // An input something else plays into by now: the sound is added to it, as a cable pulled there would be.
    for (const { from, to } of later) {
        for (const line of connectLines({ kinds, patch: target.patch, layout: target.layout, song: target.song }, from, to)) take(target, line);
    }
    return target;
}
