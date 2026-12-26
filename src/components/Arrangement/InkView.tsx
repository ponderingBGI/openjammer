/**
 * What was just played, in its instrument's lane: notes still wet, or the wave
 * of what was sung, that dry as you watch. A press keeps them where the outline shows. The phrases
 * before it are a press back.
 */

import { memo, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Hint, IconChevronRight, IconClose } from '@openjammer/oj-ui';
import { HINTS } from '../../hints';
import type { Timebase } from '../../song/time';
import { keepPhrase, phraseWindow, useInk, wetPhrases, type InkNote, type Phrase } from '../../song/ink';
import type { OpenLane } from '../../song/beginSong';
import type { ArrangementTrack } from '../../song/types';
import type { PitchRange } from '../../store/trackLaneViewStore';
import { noteForce } from '../PianoRoll/geometry';
import { LEAST_NOTE, pitchRows, shareBox, type Part, type Share } from './geometry';
import { InkWave } from './InkWave';
import { registerTimelineFrameWriter } from './sharedAnimationFrame';

/** Notes drawn together: a key draws its own few again, and not the thousands before them. */
const DRAWN_TOGETHER = 100;

interface InkNotesProps {
    notes: readonly InkNote[];
    /** Where the phrase begins in its box, in ticks. */
    at: number;
    pxPerTick: number;
    /** Where the lane's highest pitch is drawn, and which it is. */
    top: number;
    hi: number;
    row: number;
    thick: number;
    /** Among the notes of an open clip, and as clear as they are. */
    inside: boolean;
}

const InkNotes = memo(function InkNotes({ notes, at, pxPerTick, top, hi, row, thick, inside }: InkNotesProps) {
    return notes.map((note, index) => (
        <i
            key={index}
            data-held={note.down ? note.tick : undefined}
            style={{
                left: (at + note.tick) * pxPerTick,
                top: top + (hi - note.pitch) * row + (row - thick) / 2,
                width: note.down ? undefined : Math.max(LEAST_NOTE, note.durTick * pxPerTick),
                height: thick,
                ...(inside ? { '--note-force': `${noteForce(note.vel) * 100}%` } : { opacity: 0.6 + 0.4 * (note.vel / 127) }),
            } as CSSProperties}
        />
    ));
}, ({ notes: was, ...before }, { notes, ...now }) => (
    was.length === notes.length && was.every((note, index) => note === notes[index]) && (Object.keys(now) as (keyof typeof now)[]).every((key) => before[key] === now[key])
));

export function InkView({ phrase, on, track, pxPerTick, timebase: tb, laneHeight, pitches, above, below, inside, sight, share }: {
    phrase: Phrase;
    /** The track it goes to, or the instrument that gets one with it. */
    on: string | OpenLane;
    track: ArrangementTrack;
    pxPerTick: number;
    timebase: Timebase;
    laneHeight: number;
    pitches: PitchRange;
    above: number;
    below: number;
    /** The clip in its lane is open: there the notes that are kept can be taken, so only the wet ones themselves are pressed to keep them. */
    inside: boolean;
    /** What of the lane is in sight, in pixels from its start. */
    sight: Part;
    /** The part of the lane's height a sound takes beside those it is heard with. */
    share?: Share;
}) {
    const boxRef = useRef<HTMLDivElement>(null);
    const heldRef = useRef<HTMLDivElement>(null);
    /** Until when what is held has been drawn. */
    const [until, setUntil] = useState(phrase.startedAt);
    const held = phrase.take ? !phrase.take.over : phrase.notes.some((note) => note.down);
    const { from, to, notesAt } = phraseWindow(phrase, track, tb, Math.max(until, phrase.startedAt));

    // What a finger still holds grows with it.
    useEffect(() => {
        if (!held) return;
        return registerTimelineFrameWriter((now) => {
            const ticks = (now - phrase.startedAt) * phrase.ticksPerMs;
            for (const note of heldRef.current?.querySelectorAll<HTMLElement>('[data-held]') ?? []) {
                note.style.width = `${Math.max(LEAST_NOTE, (ticks - Number(note.dataset.held)) * pxPerTick)}px`;
            }
            const next = phraseWindow(phrase, track, tb, now);
            // The box of a sound grows by itself, and moves on where it no longer fits.
            if (next.from !== from || (!phrase.take && next.to !== to)) setUntil(now);
        });
    }, [held, phrase, track, tb, pxPerTick, from, to]);

    const { top: y, height } = shareBox(laneHeight, share);
    const { top, row } = pitchRows(pitches, height, { above, below });
    const thick = inside ? Math.max(2, row - 1) : Math.max(3, Math.min(5, row));
    const wet = useInk((state) => state.phrases);
    const { before, after } = useMemo(() => {
        const all = wetPhrases(wet, phrase.on);
        const at = all.findIndex((item) => item.id === phrase.id);
        return { before: at > 0, after: at >= 0 && at < all.length - 1 };
    }, [wet, phrase.on, phrase.id]);
    // Escape is about what was played last, which an earlier one looked at is not, and never about what went into a loop.
    const last = useInk((state) => state.phrases.at(-1)?.id === phrase.id) && !phrase.looped;
    const { look, wipe } = useInk.getState();
    const what = phrase.take ? 'what was heard' : phrase.notes.length === 1 ? 'the note you played' : `the ${phrase.notes.length} notes you played`;

    return (
        <div ref={boxRef} className={`arrangement-ink${inside && !phrase.take ? ' is-inside' : ''}${phrase.keeping ? ' is-keeping' : ''}${phrase.looped ? ' is-looped' : ''}`} style={{ left: from * pxPerTick, top: y, width: (to - from) * pxPerTick, height }} data-testid="ink" onPointerDown={(event) => event.stopPropagation()} onClick={(event) => { if (inside && (event.target as Element).closest('.arrangement-ink__notes')) void keepPhrase(phrase, on); }} onDoubleClick={(event) => event.stopPropagation()}>
            <Hint {...HINTS.keepInk}>
                <button type="button" className="arrangement-ink__keep" aria-label={`Keep ${what}`} onClick={() => void keepPhrase(phrase, on)} />
            </Hint>
            {phrase.take && <InkWave take={phrase.take} box={boxRef} left={from * pxPerTick} pxPerSecond={phrase.ticksPerMs * 1000 * pxPerTick} height={height} sight={sight} />}
            <div ref={heldRef} className="arrangement-ink__notes" aria-hidden="true">
                {Array.from({ length: Math.ceil(phrase.notes.length / DRAWN_TOGETHER) }, (_, i) => (
                    <InkNotes key={i} notes={phrase.notes.slice(i * DRAWN_TOGETHER, (i + 1) * DRAWN_TOGETHER)} at={notesAt - from} pxPerTick={pxPerTick} top={top} hi={pitches.hi} row={row} thick={thick} inside={inside} />
                ))}
            </div>
            <div className="arrangement-ink__more">
                {before && <button type="button" aria-label="The phrase before" onClick={() => look(phrase.on, -1)}><IconChevronRight size={12} className="is-back" /></button>}
                {after && <button type="button" aria-label="The phrase after" onClick={() => look(phrase.on, 1)}><IconChevronRight size={12} /></button>}
                <Hint {...(last ? HINTS.dropInk : HINTS.wipeInk)}><button type="button" aria-label="Wipe it away" onClick={() => wipe(phrase.id)}><IconClose size={12} /></button></Hint>
            </div>
        </div>
    );
}
