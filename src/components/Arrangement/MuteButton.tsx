import { useRef } from 'react';
import { Hint, LaneButton } from '@openjammer/oj-ui';
import { songId } from '../../core/coreSongNotes';
import { bringInOrOut } from '../../song/bringIn';
import { useArrangementStore } from '../../store/arrangementStore';

/** Held this long, it waits for the bar. */
const HELD_MS = 300;

/** A press silences a track or lets it be heard. Held, or with Shift, that comes on the next bar line of a song that plays, and the lane fills until then. */
export function MuteButton({ trackId, name, mute }: { trackId: string; name: string; mute: boolean }) {
    const down = useRef(Infinity);
    const isPlaying = useArrangementStore((state) => state.isPlaying);
    const press = (event: { shiftKey: boolean; timeStamp: number; detail: number }) => {
        // A click by the keyboard (`detail` 0) was never held down.
        const held = event.detail > 0 && event.timeStamp - down.current > HELD_MS;
        down.current = Infinity;
        const state = useArrangementStore.getState();
        if (event.shiftKey || held || state.comesIn.some(({ tracks }) => typeof tracks[trackId] === 'boolean')) bringInOrOut(trackId);
        else state.apply({ kind: 'setTrackMute', trackId, mute: !mute });
    };
    return (
        <Hint hint={isPlaying ? 'Hold: on the next bar' : null}>
            <LaneButton
                tone="mute" data-press={`mute.${songId(trackId)}`} aria-label={`Mute ${name}`} aria-pressed={mute}
                onPointerDown={(event) => { down.current = event.timeStamp; }}
                onClick={press}
            >
                M
            </LaneButton>
        </Hint>
    );
}
