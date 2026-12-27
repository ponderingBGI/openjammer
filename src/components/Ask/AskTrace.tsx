/**
 * One ask on the canvas, from the moment it was said: a small slip with the
 * words on it that stays where it was asked, its string humming while the
 * work goes on. At the end it says what is there now, and is gone.
 */

import { useCallback, useEffect, useState } from 'react';
import { Button, IconButton, IconClose } from '@openjammer/oj-ui';
import { openExternal } from '../../ai/tauri';
import type { Position } from '../../engine/types';
import { atWork, useAskStore, type Ask } from '../../store/askStore';
import { useCanvasStore } from '../../store/canvasStore';
import { RustInstallPill } from './RustInstallPill';
import { Strand } from './Strand';
import { useMorph, type Box } from './useMorph';

/** How long an answer stays: time to look up, and to read it. */
const LOOK_UP_MS = 1_800;
const READ_MS_A_LETTER = 55;
const FAILED_MS = 9_000;
/** Nothing was said: there is nothing to do about it. */
const UNHEARD_MS = 2_500;
const ABOVE_PEBBLE = 10;

interface AskTraceProps {
    ask: Ask;
    /** Its place on the canvas. */
    spot: Position;
    /** The pebble, for one asked there: it stays on the screen and grows up from it, whatever the canvas does. */
    pebble?: Box;
    /** It stands beside the string of the pebble, in one box with it. */
    joined?: boolean;
    /** How far below that place it hangs, under the ones asked there before it; at the pebble, how far above. */
    below: number;
    /** The box it was asked in, in screen points: it shrinks out of that. */
    from: Box;
    /** Where its string is, in screen points, for the light to start from. */
    strand: (id: number, element: HTMLElement | null) => void;
}

function textOf(ask: Ask): string {
    if (ask.phase === 'working') return ask.words || 'What you said';
    if (ask.phase !== 'hearing') return ask.text || 'Done.';
    // Only the first time there is something to wait for.
    return ask.fetched !== undefined && ask.fetched < 1 ? `Learning to listen, ${Math.round(ask.fetched * 100)}%` : '';
}

export function AskTrace({ ask, spot, pebble, joined = false, below, from, strand }: AskTraceProps) {
    const { stop, clear } = useAskStore.getState();
    // The slip goes with the canvas; only its shape is a spring.
    const at = useCanvasStore((state) => (pebble ? pebble.x : state.canvasToScreen(spot).x));
    const top = useCanvasStore((state) => (pebble ? pebble.y : state.canvasToScreen(spot).y));
    const [start] = useState<Box>(() => ({ x: from.x - at, y: from.y - top, width: from.width, height: from.height }));
    const up = pebble !== undefined;
    const tall = joined ? pebble?.height : undefined;
    const place = useCallback(({ height }: { height: number }) => ({ x: 0, y: tall !== undefined ? tall - height : up ? -height - ABOVE_PEBBLE - below : below }), [up, below, tall]);
    const { box, inside } = useMorph(place, start);
    const [held, setHeld] = useState(false);

    const over = !atWork(ask);
    const { link } = ask;
    useEffect(() => {
        if (!over || held) return;
        const timer = setTimeout(() => clear(ask.id), ask.unheard ? UNHEARD_MS : ask.phase === 'failed' ? FAILED_MS : LOOK_UP_MS + (ask.text.length + (ask.learnt ?? []).join().length) * READ_MS_A_LETTER);
        return () => clearTimeout(timer);
    }, [over, held, clear, ask.id, ask.phase, ask.text, ask.learnt, ask.unheard]);

    const end = (
        <IconButton className="ask-slip__stop" label={over ? 'Clear' : 'Stop'} onClick={() => (over ? clear : stop)(ask.id)}>
            <IconClose />
        </IconButton>
    );

    return (
        <div className="ask-trace" style={{ transform: `translate3d(${at}px, ${top}px, 0)` }}>
            <div ref={box} className="ask-box ask-slip" data-phase={ask.phase} data-joined={joined} onPointerEnter={() => setHeld(true)} onPointerLeave={() => setHeld(false)}>
                <div ref={inside} className="ask-slip__inside">
                    <span ref={(element) => strand(ask.id, element)} className="ask-slip__strand">
                        <Strand mood={over ? 'still' : 'working'} pluck={over ? 1 : 0} />
                        {!joined && end}
                    </span>
                    <span className="ask-slip__text" role="status">
                        {textOf(ask)}
                        {over && ask.learnt?.map((note) => (
                            <small key={note} className="ask-slip__learnt">Remembered: {note}</small>
                        ))}
                    </span>
                    {link && (
                        <Button variant="ghost" onClick={() => void openExternal(link.url)}>
                            {link.words}
                        </Button>
                    )}
                    {!over && ask.doing === 'write_node' && <RustInstallPill />}
                    {joined && end}
                </div>
            </div>
        </div>
    );
}
