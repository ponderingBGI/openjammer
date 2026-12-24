/**
 * What the person has just played, and the song does not have yet: the
 * assistant reads it with the ask, in the lines that write music, so that "add
 * drums to that" knows its tempo and its notes. A `played` line of an edit puts
 * it into the song as they played it, `played loop` with the loop around it.
 */

import type { CoreGraphBinding } from '../../core/coreGraph';
import { songId } from '../../core/coreSongNotes';
import { keepPhrase, phraseEnd } from '../../song/ink';
import { closeLoop, freshlyPlayed, roundHeard } from '../../song/loopInk';
import { DEFAULT_PPQ, timebase } from '../../song/time';
import { useArrangementStore } from '../../store/arrangementStore';
import type { Held } from './chosen';
import { printHeld } from './music';

/** What was played up to `asked`, in words and lines; empty when there is nothing. */
export function printPlayed(binding: CoreGraphBinding, asked: number): string {
    const all = freshlyPlayed(asked);
    if (!all.length) return '';
    const { arrangement } = useArrangementStore.getState();
    const { patch } = binding.model();
    const along = all[0]!.phrase.along;
    const heard = along ? null : roundHeard(all, asked);
    const tempoBpm = heard?.bpm ?? arrangement?.tempoBpm ?? (60_000 * all[0]!.phrase.ticksPerMs) / DEFAULT_PPQ;
    const tb = timebase({ ...arrangement, tempoBpm });
    const perMs = (tb.ppq * tempoBpm) / 60_000;
    const zero = Math.min(...all.map(({ phrase }) => phrase.startedAt));
    // Near enough to read: the song gets it as it was played.
    const step = tb.ticksPerBeat / 4;
    const lines = all.flatMap(({ phrase, on }) => {
        const track = typeof on === 'string' ? arrangement?.tracks.find((item) => (item.id ?? item.ref) === on) : undefined;
        const id = track ? songId(track.id ?? track.ref) : phrase.on;
        if (phrase.take) return [`# ${id}: a recording of ${Math.max(1, Math.round((phraseEnd(phrase, asked) - phrase.startedAt) / 1000))} seconds`];
        const place = (tick: number) => (along ? phrase.startTick + tick : (phrase.startedAt - zero + tick / phrase.ticksPerMs) * perMs);
        const long = (ticks: number) => (along ? ticks : (ticks / phrase.ticksPerMs) * perMs);
        const notes = phrase.notes.map((note, i) => ({
            note: { id: `${i}`, pitch: note.pitch, vel: note.vel, durTick: Math.max(step, Math.round(long(note.durTick) / step) * step), tick: 0 },
            at: Math.max(0, Math.round(place(note.tick) / step) * step),
        }));
        const held = { track: { name: id, ref: phrase.on, clips: [] }, clip: { startTick: 0, lengthTick: Infinity }, whole: false, notes } as unknown as Held;
        return printHeld(tb, id, held, patch.nodes.get(phrase.on)?.kind) ?? [`# ${id}: ${notes.length} notes`];
    });
    return `# ${along ? 'played along with the song' : `about ${heard ? `${heard.bpm} bpm, ${heard.bars} bar${heard.bars > 1 ? 's' : ''}` : `at the song's ${Math.round(tempoBpm)} bpm`}`}\n${lines.join('\n')}`;
}

/** Put what was played up to `asked` into the song. Why not, when there is nothing to put. */
export async function takePlayed(asked: number, looped: boolean): Promise<string | null> {
    const all = freshlyPlayed(asked);
    if (!all.length) return 'there is nothing they have played that is not in the song yet';
    const now = performance.now();
    if (looped) return closeLoop(now, asked) ? null : 'a loop is running already, or they are recording: what they play goes into it';
    await Promise.allSettled(all.map(({ phrase, on }) => keepPhrase(phrase, on, { at: now, choose: false })));
    return null;
}
