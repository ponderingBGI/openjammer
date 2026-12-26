/**
 * A conversation with the assistant, where the assistant is: the pebble opens
 * into this while the two talk, whoever began it, a hand or a pad. Its string
 * moves with the voice of whoever speaks. What they said stands there as it is
 * heard, and what it answers as it is said; once there was time to read it,
 * the string is alone again and out of the way of the music.
 */

import { IconButton, IconClose, IconMic, IconMicOff } from '@openjammer/oj-ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { SPEAKS } from '../../ai/voice/turns';
import { atWork, useAskStore, type Ask, type Talk } from '../../store/askStore';
import { Strand } from './Strand';
import { useMorph, type Box } from './useMorph';

const READ_MS = 4_000;
const READ_MS_A_LETTER = 55;
/** How long the pebble takes to be a pebble again. */
const CLOSES_MS = 260;
/** The string of the pebble, and how long it is while they talk, alone and under words. */
const STRING = { closed: 26, alone: 72, wide: 214 };

/** What it is at, by the tool it uses, for whoever waits. */
const AT: Readonly<Record<string, string>> = { look: 'Looking', devices: 'Looking', read_song: 'Looking', settings: 'Looking', edit: 'Changing it', edit_song: 'Changing the song', write_node: 'Building it' };

interface AskTalkProps {
    /** The pebble it grows out of. */
    pebble: Box;
    /** Whether that is in the bar at the top: it grows down and to the left there. */
    under: boolean;
    /** The pad that begins it, and mutes them, by its name. */
    pad?: string;
    /** Where its string is, for the light to start from. */
    strand: (element: HTMLElement | null) => void;
    /** How much taller than the pebble it is: what hangs there makes room. */
    onTall: (more: number) => void;
}

/** What stands in it, or nothing. */
function linesOf({ up, theirs, its, muted }: Talk, asks: readonly Ask[], pad: string | undefined, said: boolean): { theirs?: string; its?: string; quiet?: string } {
    const last = asks.at(-1);
    const working = asks.some(atWork);
    // The first time there is something to wait for.
    if (last?.phase === 'hearing' && last.fetched !== undefined && last.fetched < 1) return { quiet: `Learning to listen, ${Math.round(last.fetched * 100)}%` };
    if (theirs === SPEAKS) return working || muted ? { quiet: 'One moment' } : { its: 'I’m listening.' };
    if (theirs || its) return { theirs, its, quiet: working && !its ? AT[last?.doing ?? ''] ?? 'On it' : undefined };
    if (working) return { quiet: 'On it' };
    if (muted) return { quiet: pad ? `Muted. ${pad} to talk` : 'Muted' };
    if (!up) return { quiet: 'One moment' };
    return said ? {} : { its: 'I’m listening.', quiet: pad ? `${pad} again to mute yourself` : undefined };
}

/** The last conversation for a moment after it ended, and whether it is on. */
function useLeaving(talk: Talk | null): { talk: Talk | null; on: boolean } {
    const [last, setLast] = useState(talk);
    if (talk && talk !== last) setLast(talk);
    useEffect(() => {
        if (talk || !last) return;
        const timer = setTimeout(() => setLast(null), CLOSES_MS);
        return () => clearTimeout(timer);
    }, [talk, last]);
    return { talk: talk ?? last, on: talk !== null };
}

/** Whether the conversation is drawn, for the pebble to give its place. */
export function AskTalk(props: AskTalkProps & { onShown: (shown: boolean) => void }) {
    const { talk, on } = useLeaving(useAskStore((state) => state.talk));
    const { onShown } = props;
    const shown = talk !== null;
    useEffect(() => onShown(shown), [onShown, shown]);
    return talk && <Open {...props} talk={talk} on={on} />;
}

function Open({ pebble, under, pad, strand, onTall, talk, on }: AskTalkProps & { talk: Talk; on: boolean }) {
    const all = useAskStore((state) => state.asks);
    const asks = all.filter(({ id }) => id > talk.since);
    const working = asks.some(atWork);
    /** Somebody speaks, or waits for what comes of it. */
    const busy = working || talk.theirs === SPEAKS;
    const { x, y, width: side, height: tall } = pebble;
    const place = useCallback(({ width, height }: { width: number; height: number }) => (under ? { x: x + side - width, y } : { x, y: y + tall - height }), [under, x, y, side, tall]);
    const [from] = useState(pebble);
    const { box, inside } = useMorph(place, from);

    /** Whether anything was said in it yet. */
    const [said, setSaid] = useState(false);
    if (!said && (talk.theirs || talk.its || asks.length)) setSaid(true);
    const lines = linesOf(talk, asks, pad, said);
    const text = [lines.theirs, lines.its, lines.quiet].filter(Boolean).join(' ');
    const [read, setRead] = useState('');
    const [held, setHeld] = useState(false);
    useEffect(() => {
        if (!text || busy || !talk.up || held) return;
        const timer = setTimeout(() => setRead(text), READ_MS + text.length * READ_MS_A_LETTER);
        return () => clearTimeout(timer);
    }, [text, busy, talk.up, held]);
    // An answer that was read before is read again when it is given again.
    if (read && read !== text) setRead('');
    const open = on && text !== '' && (read !== text || busy || held);

    const more = useRef(onTall);
    useEffect(() => {
        more.current = onTall;
    }, [onTall]);
    useEffect(() => {
        const content = inside.current;
        if (!content || typeof ResizeObserver === 'undefined') return;
        const watch = new ResizeObserver(() => more.current(content.offsetHeight - tall));
        watch.observe(content);
        return () => {
            watch.disconnect();
            more.current(0);
        };
    }, [inside, tall]);

    // The light on what was changed goes once it was seen.
    const over = asks.filter((ask) => !atWork(ask)).map(({ id }) => id).join();
    useEffect(() => {
        if (!over) return;
        const timer = setTimeout(() => over.split(',').forEach((id) => useAskStore.getState().clear(Number(id))), READ_MS);
        return () => clearTimeout(timer);
    }, [over]);

    const { hears, says, muted, press, end } = talk;
    const mutes = muted ? 'Talk' : 'Mute yourself';
    const level = useCallback(() => Math.max(hears(), says()), [hears, says]);
    return (
        <div ref={box} className="ask-box ask-talk" role="group" aria-label="Talking with the assistant" data-under={under} data-on={on} onPointerEnter={() => setHeld(true)} onPointerLeave={() => setHeld(false)}>
            <div ref={inside} className="ask-talk__inside" data-open={open}>
                {open && (
                    <div className="ask-talk__words">
                        {lines.theirs && <p className="ask-talk__theirs">{lines.theirs}</p>}
                        {lines.its && <p className="ask-talk__its">{lines.its}</p>}
                        {lines.quiet && <p className="ask-talk__quiet">{lines.quiet}</p>}
                    </div>
                )}
                <div className="ask-talk__row">
                    <button ref={strand} type="button" className="ask-talk__string" data-press="talk" aria-label={mutes} onClick={press}>
                        <Strand mood={!on || !talk.up ? 'still' : working ? 'working' : muted && !open ? 'still' : 'listening'} level={level} pluck={talk.up ? 1 : 0} width={!on ? STRING.closed : open ? STRING.wide : STRING.alone} height={22} />
                    </button>
                    {on && (
                        <>
                            <IconButton className="ask-talk__mic" label={mutes} data-muted={muted} onClick={press}>
                                {muted ? <IconMicOff /> : <IconMic />}
                            </IconButton>
                            <IconButton className="ask-talk__end" label="End the talk" onClick={end}>
                                <IconClose />
                            </IconButton>
                        </>
                    )}
                </div>
                {/* Read out once it is whole, not word by word. */}
                <span className="sr-only" role="status">{talk.up ? (working ? '' : talk.its || (muted ? 'Muted' : said ? '' : 'Listening')) : ''}</span>
            </div>
        </div>
    );
}
