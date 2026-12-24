/** What the cards of a song and of the decks share: their colours as painted, and what closes while a start waits. */

import { useEffect, useRef, useState } from 'react';
import { useCoreRuntime } from '../../../core/coreRuntime';
import { transportRolling, useCoreTransport } from '../../../core/coreTransport';
import { closed, Playhead } from '../../../core/songGrid';
import { everyLiveInCard } from '../../../motion/live';
import { timebase } from '../../../song/time';
import { useArrangementStore } from '../../../store/arrangementStore';
import type { Palette } from './songTiles';

export interface Colours {
    wave: Palette;
    /** The wave on the colour of what is heard. */
    heard: Palette;
    ink: string;
    ground: string;
    sound: string;
}

/** The colours of the card as they are painted now. */
function coloursOf(element: Element): Colours {
    const style = getComputedStyle(element);
    const of = (name: string) => style.getPropertyValue(name).trim();
    return { wave: [of('--song-low'), of('--song-mid'), of('--song-high')], heard: [of('--heard-low'), of('--heard-mid'), of('--heard-high')], ink: of('--text-primary'), ground: of('--bg-tertiary'), sound: of('--audio-connection') };
}

/** Counts the changes of the page's colours. */
export function useColours(element: { current: Element | null }): Colours | null {
    const [colours, setColours] = useState<Colours | null>(null);
    useEffect(() => {
        const read = () => setColours((was) => {
            const now = element.current && coloursOf(element.current);
            return now && was && JSON.stringify(now) === JSON.stringify(was) ? was : now;
        });
        read();
        const watch = new MutationObserver(read);
        watch.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class', 'data-theme'] });
        return () => watch.disconnect();
    }, [element]);
    return colours;
}

/** The song's loop in beats of the transport, while it is on. */
function loopInBeats(): { from: number; to: number } | undefined {
    const { arrangement, loopOn } = useArrangementStore.getState();
    const loop = loopOn ? arrangement?.locations?.find(({ kind }) => kind === 'loop') : undefined;
    if (!arrangement || loop?.endTick === undefined) return undefined;
    const { ticksPerBeat } = timebase(arrangement);
    return { from: loop.startTick / ticksPerBeat, to: loop.endTick / ticksPerBeat };
}

/** While something waits for the transport's next line of `beats`, say each frame how near it is, from 0 to 1. */
export function useClosing(waits: boolean, beats: number, show: (share: number) => void): void {
    const hub = useCoreRuntime((state) => state.hub);
    const transport = useCoreTransport((state) => state.node);
    const head = useRef(new Playhead());
    useEffect(() => {
        if (!hub || !waits || !transport || !(beats > 0)) return undefined;
        const [position, tempo] = [`${transport}.position`, `${transport}.bpm`];
        head.current.put(Number(hub.get(position)) || 0);
        const offs = [
            hub.subscribe(position, (value) => head.current.hear(Number(value) || 0)),
            hub.subscribe(tempo, () => {}),
            everyLiveInCard((seconds) => {
                const rolls = transportRolling(useCoreTransport.getState());
                show(closed(head.current.go(Math.min(0.1, seconds), rolls ? (Number(hub.get(tempo)) || 0) / 60 : 0, null), beats, loopInBeats()));
                return false;
            }),
        ];
        return () => offs.forEach((off) => off());
    }, [hub, waits, transport, beats, show]);
}
