import { useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { Hint } from '@openjammer/oj-ui';
import { announce } from '../../a11y/announce';
import { HINTS } from '../../hints';
import { pulledTo, seamNear, timesOf, windowOf } from '../../song/rounds';
import { timebase } from '../../song/time';
import type { ArrangementClip } from '../../song/types';
import type { Verb } from '../../song/verbs';
import { useArrangementStore } from '../../store/arrangementStore';
import { gridTicks, snapTimeline, useEditingContextStore } from '../../store/editingContextStore';
import { dragEdit } from '../PianoRoll/dragEdit';

/** Half as wide as the roll is, in pixels. */
const RADIUS = 9;
/** How near to a seam the hand is when it holds there, in pixels. */
const SEAM_PULL_PX = 14;

const countLabel = (times: number) => `×${Math.round(times * 100) / 100}`;

/**
 * The rest of a clip, rolled up at its end. Pull it and the clip comes off the
 * roll again and again; push it back and it rolls up. A press alone lets one
 * more round off. The clip's own edge beside it still cuts, as it always did.
 */
export function ClipRoll({ clip, left, y, height, until, pxPerTick, selected, name, onPull }: {
    clip: ArrangementClip;
    /** Where the clip ends, in pixels of the lane. */
    left: number;
    /** Where the clip stands in its lane. */
    y: number;
    height: number;
    /** Where the next clip begins, in ticks. */
    until: number;
    pxPerTick: number;
    selected: boolean;
    name: string;
    /** While the hand pulls: the clip shows its newest seam. */
    onPull: (pulling: boolean) => void;
}) {
    const [pulling, setPulling] = useState(false);
    const clipId = clip.id!;
    const end = clip.startTick + clip.lengthTick;
    const times = timesOf(clip);

    const show = (on: boolean) => { setPulling(on); onPull(on); };
    const to = (base: ArrangementClip, tick: number): Verb[] => {
        const { arrangement } = useArrangementStore.getState();
        return arrangement ? [{ kind: 'setClipWindow', clipId, ...windowOf(pulledTo(arrangement, base, Math.min(tick, until))) }] : [];
    };
    const say = () => {
        const now = useArrangementStore.getState().arrangement?.tracks.flatMap((track) => track.clips).find((item) => item.id === clipId);
        if (now) announce(now.round ? `${name} plays ${countLabel(timesOf(now)).slice(1)} times.` : `${name} plays once.`);
    };
    /** Whole rounds more or fewer: what is cut off is made whole first. */
    const step = (by: 1 | -1) => {
        const whole = by > 0 ? Math.floor(times + 1e-6) + 1 : Math.max(1, Math.ceil(times - 1e-6) - 1);
        useArrangementStore.getState().apply(to(clip, Math.round(end + (whole - times) * (clip.round ?? clip.lengthTick))));
        say();
    };

    const pull = (event: ReactPointerEvent<HTMLElement>) => {
        const { arrangement, isGestureOpen } = useArrangementStore.getState();
        if (event.button !== 0 || !arrangement || isGestureOpen()) return;
        event.stopPropagation();
        const roll = event.currentTarget;
        const lane = roll.closest('.arrangement-lane')!;
        const tickAt = (clientX: number) => (clientX - lane.getBoundingClientRect().left) / pxPerTick;
        const held = end - tickAt(event.clientX);
        const { ticksPerBeat, ticksPerBar } = timebase(arrangement);
        const context = useEditingContextStore.getState();
        const gridUnitTicks = gridTicks(context.gridUnit, ticksPerBeat, ticksPerBar, pxPerTick);
        dragEdit(event, {
            label: 'Repeat clip',
            on: 'arrangement',
            edit: (hand) => {
                show(true);
                const rawTick = tickAt(hand.clientX) + held;
                const free = hand.ctrlKey || hand.metaKey;
                const seam = seamNear(clip, rawTick);
                if (!free && Math.abs(seam - rawTick) * pxPerTick < SEAM_PULL_PX) return to(clip, seam);
                return to(clip, Math.round(snapTimeline({ rawTick, gridUnitTicks, pxPerTick, mode: context.snapMode, invert: free }).tick));
            },
            end: ({ dragged, kept }) => {
                show(false);
                // The keys are the song's again: Space plays it, Enter keeps what was played.
                roll.blur();
                if (!kept) return;
                if (dragged) say();
                else step(1);
            },
        });
    };
    const key = (event: KeyboardEvent) => {
        const by = event.key === 'ArrowRight' || event.key === 'Enter' || event.key === ' ' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
        if (!by) return;
        event.preventDefault();
        event.stopPropagation();
        step(by);
    };

    return (
        <Hint {...HINTS.clipRoll}>
            <button
                type="button"
                className={`arrangement-clip-roll${selected ? ' is-selected' : ''}${pulling ? ' is-pulling' : ''}`}
                style={{ left, top: y, height }}
                aria-label={`Repeat ${name}`}
                data-clip-roll={clipId}
                onPointerDown={pull}
                onKeyDown={key}
            >
                {/* It turns as far as what has come off it is long. */}
                <svg width={RADIUS * 2} height={RADIUS * 2} viewBox="-9 -9 18 18" aria-hidden="true" style={{ rotate: `${(times * (clip.round ?? clip.lengthTick) * pxPerTick) / RADIUS}rad` }}>
                    <circle r="8.25" />
                    <path d="M0 0a1.6 1.6 0 0 1 3.2 0a3.4 3.4 0 0 1-6.8 0a4.6 4.6 0 0 1 9.2 0a5.9 5.9 0 0 1-9.6 4.6" />
                </svg>
                {pulling && <span key={Math.floor(times + 1e-6)}>{countLabel(times)}</span>}
            </button>
        </Hint>
    );
}
