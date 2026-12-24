/**
 * The side of a record becomes songs: its wave from the needle to the end, a
 * line where each song begins, and under it the songs with their names. What
 * stands on the sleeve is looked up by artist and album, and says how they are
 * called and where they begin. A press on the wave plays from there; a line is
 * dragged, a double press makes a new one.
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { Button, Chip, Hint, IconBin, IconButton, IconSpeaker, Input, List, ListRow, PanelHeader, Spinner } from '@openjammer/oj-ui';
import { toast } from 'sonner';
import { heardOf, hearFile, hearFrom, stopHearing, useHearing } from '../../core/audition';
import { useCoreLibraryPanel } from '../../core/coreLibraryPanel';
import { HINTS } from '../../hints';
import { everyFrame } from '../../motion/spring';
import { keepSide } from '../../side/keepSide';
import { addSong, beginStep, callSong, chooseSide, HEARD, joinSong, laySleeve, moveSong, partsOf, redoStep, undoStep, useSide } from '../../side/sideStore';
import { findSleeves, sidesOf, type Sleeve } from '../../side/sleeves';
import { formatClock } from '../../utils/audioMetadata';
import { Beside } from '../Beside/Beside';
import { wavePath } from '../Nodes/drawn/pads';
import './SideSplit.css';

const WAVE = { x: 0, y: 0, width: 360, height: 72 };
/** Words are looked up once nobody types for so long, in milliseconds. */
const TYPED = 700;
const wordsOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function SideSplit() {
    const { side, songs, to, why, sides, is, album, keeping, close } = useSide();
    const parts = useMemo(() => partsOf({ side, songs, to }), [side, songs, to]);
    const heard = useHeardSong(parts, side?.sound.seconds ?? 0);
    // What had the keys may have gone with its song: they stay here, or the next Ctrl+Z is the canvas's.
    const panel = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => { if (document.activeElement === document.body) panel.current?.focus({ preventScroll: true }); }, [songs.length]);

    const hear = (from: number) => {
        if (!side) return;
        const part = from / side.sound.seconds;
        if (useHearing.getState().id === HEARD) hearFrom(part);
        else void hearFile(HEARD, false, async () => side.sound.whole(), part).catch((error: unknown) => toast.error('Cannot be played', { description: wordsOf(error) }));
    };
    const keep = async () => {
        try {
            // Another may be open by now, and stays.
            if (!await keepSide()) return;
            close();
            useCoreLibraryPanel.getState().showList(null);
        } catch (error) {
            toast.error('Not all songs were kept', { description: wordsOf(error) });
        }
    };

    return <Beside ref={panel} label="Split into songs" size="form" onClose={close} className="side-split" onKeyDownCapture={(event) => {
        // The step before of the side, not of the canvas behind it. A field that looks something up has its own.
        const key = event.key.toLowerCase();
        if (!(event.ctrlKey || event.metaKey) || (key !== 'z' && key !== 'y') || (event.target as HTMLElement).matches('[type="search"]')) return;
        event.preventDefault();
        event.stopPropagation();
        if (key === 'y' || event.shiftKey) redoStep();
        else undoStep();
    }}>
        <PanelHeader title="Split into songs" onClose={close} />
        {!side && <div className="side-split__wait" role="status">{why ?? <Spinner size={20} />}</div>}
        {side && <>
            <SleeveSearch />
            <SideWave onHear={hear} />
            {sides.length > 1 && <div className="side-split__sides" role="group" aria-label={album}>
                {sides.map(({ name }, n) => <button key={n} type="button" className="sound-shelf__tag" aria-pressed={n === is} onClick={() => chooseSide(n)}><Chip pressed={n === is}>{name}</Chip></button>)}
            </div>}
            <List className="side-split__songs" aria-label="Songs">
                {parts.map(({ from, to: end, title, artist }, n) => <ListRow
                    key={n}
                    className="side-split__song"
                    actions={<>
                        <IconButton label={`Hear song ${n + 1}`} hint={n === heard ? HINTS.sideStop : undefined} aria-pressed={n === heard} icon={<IconSpeaker size={15} />} onClick={() => (n === heard ? stopHearing() : hear(from))} />
                        {songs.length > 1 && <IconButton label={`Take song ${n + 1} off`} hint={HINTS.sideJoin} icon={<IconBin size={15} />} onClick={() => joinSong(n)} />}
                    </>}
                >
                    <span className="side-split__number">{n + 1}</span>
                    <span className="side-split__names">
                        <Input aria-label={`Title of song ${n + 1}`} placeholder={`Song ${n + 1}`} value={title} onChange={(event) => callSong(n, { title: event.target.value })} />
                        <Input aria-label={`Artist of song ${n + 1}`} placeholder="Artist" value={artist} onChange={(event) => callSong(n, { artist: event.target.value })} />
                    </span>
                    <span className="side-split__length">{formatClock(end - from)}</span>
                </ListRow>)}
            </List>
            <footer className="side-split__foot">
                <Button variant="primary" hint={HINTS.sideKeep} aria-disabled={keeping !== null} onClick={() => void keep()}>
                    {keeping === null ? `Keep ${songs.length} song${songs.length === 1 ? '' : 's'}` : `${keeping} of ${songs.length}`}
                </Button>
            </footer>
        </>}
    </Beside>;
}

/** The field for artist and album, and the records found. */
function SleeveSearch() {
    const [words, setWords] = useState('');
    const [found, setFound] = useState<readonly Sleeve[] | 'looking' | string | null>(null);
    const field = useRef<HTMLInputElement>(null);
    const looking = useRef<AbortController | null>(null);
    useEffect(() => () => looking.current?.abort(), []);
    /** Look something up after so many milliseconds, and nothing that was asked before. */
    const look = (after: number, ask: (signal: AbortSignal) => Promise<void>) => {
        looking.current?.abort();
        const { signal } = looking.current = new AbortController();
        setTimeout(() => {
            if (signal.aborted) return;
            setFound('looking');
            ask(signal).catch((error: unknown) => { if (!signal.aborted) setFound(navigator.onLine ? wordsOf(error) : 'Offline'); });
        }, after);
    };
    const type = (said: string) => {
        setWords(said);
        setFound(null);
        looking.current?.abort();
        if (said.trim().length >= 3) look(TYPED, async (signal) => {
            const sleeves = await findSleeves(said.trim(), signal);
            if (!signal.aborted) setFound(sleeves);
        });
    };
    const take = ({ id, title }: Sleeve) => {
        // The row that was pressed goes, and the keys with it.
        field.current?.focus();
        look(0, async (signal) => {
            const sides = await sidesOf(id, signal);
            if (signal.aborted) return;
            setFound(null);
            laySleeve(title, sides);
        });
    };
    return <div className="side-split__search">
        <Hint {...HINTS.sideSleeve} describe={false}><Input ref={field} type="search" data-autofocus="" aria-label="Artist and album" placeholder="Artist and album" value={words} onChange={(event) => type(event.target.value)} /></Hint>
        {found === 'looking' && <div className="side-split__wait" role="status" aria-label="Looking for the record"><Spinner size={16} /></div>}
        {typeof found === 'string' && found !== 'looking' && <p className="side-split__said" role="status">{found}</p>}
        {Array.isArray(found) && (found.length
            ? <List className="side-split__sleeves" aria-label="Records">
                {(found as readonly Sleeve[]).map((sleeve) => <ListRow key={sleeve.id} role="button" tabIndex={0} aria-label={`${sleeve.title}, ${sleeve.artist}`} onClick={() => take(sleeve)} onKeyDown={(event: KeyboardEvent) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); take(sleeve); } }}>
                    <span className="sound-row__name is-two"><span className="sound-row__title">{sleeve.title}</span><span className="sound-row__under"><span className="sound-row__by">{sleeve.artist}</span></span></span>
                    <span className="side-split__kind">{[sleeve.format, sleeve.year].filter(Boolean).join(' ')}</span>
                </ListRow>)}
            </List>
            : <p className="side-split__said" role="status">No match</p>)}
    </div>;
}

/** The wave of the side with a line where each song begins. */
function SideWave({ onHear }: { onHear: (from: number) => void }) {
    const { side, songs, to } = useSide();
    const box = useRef<HTMLDivElement>(null);
    const [held, setHeld] = useState<number | null>(null);
    const { peaks } = side!.levels;
    const long = side!.sound.seconds;
    const d = useMemo(() => {
        const bars = Array.from({ length: WAVE.width }, (_, n) => peaks.subarray(Math.floor((n * peaks.length) / WAVE.width), Math.max(1, Math.ceil(((n + 1) * peaks.length) / WAVE.width))).reduce((most, one) => Math.max(most, one), 0));
        return wavePath(bars, WAVE, 0, 2);
    }, [peaks]);
    const at = (clientX: number) => {
        const { left, width } = box.current!.getBoundingClientRect();
        return Math.max(0, Math.min(1, (clientX - left) / Math.max(1, width))) * long;
    };
    const heard = useHearing(({ id }) => id === HEARD);
    const drag = (n: number) => ({
        onPointerDown: (event: PointerEvent<HTMLElement>) => {
            if (event.button !== 0) return;
            event.stopPropagation();
            event.currentTarget.setPointerCapture?.(event.pointerId);
            beginStep();
            setHeld(n);
        },
        onPointerMove: (event: PointerEvent) => { if (held === n) moveSong(n, at(event.clientX)); },
        // Where it was let go it is heard: is that where the song begins?
        onPointerUp: () => {
            if (held !== n) return;
            setHeld(null);
            onHear(useSide.getState().songs[n]!.from);
        },
        onPointerCancel: () => setHeld(null),
        onKeyDown: (event: KeyboardEvent) => {
            const step = event.shiftKey ? 5 : 0.1;
            const by = { ArrowLeft: -step, ArrowRight: step }[event.key];
            if (event.key === 'Delete' || event.key === 'Backspace') joinSong(n);
            else if (event.key === 'Enter') onHear(songs[n]!.from);
            else if (by) {
                if (!event.repeat) beginStep();
                moveSong(n, songs[n]!.from + by);
            }
            else return;
            event.preventDefault();
            event.stopPropagation();
        },
    });
    const place = (seconds: number) => `${(seconds / long) * 100}%`;
    return <Hint {...HINTS.sideWave} describe={false}><div ref={box} className="side-split__wave" onClick={(event) => onHear(at(event.clientX))} onDoubleClick={(event) => addSong(at(event.clientX))}>
        <svg viewBox={`0 0 ${WAVE.width} ${WAVE.height}`} preserveAspectRatio="none" aria-hidden="true"><path d={d} /></svg>
        <div className="side-split__away" style={{ left: 0, width: place(songs[0]?.from ?? 0) }} />
        <div className="side-split__away" style={{ left: place(to), right: 0 }} />
        {heard && <Playhead />}
        {songs.map(({ from }, n) => <div
            key={n}
            role="slider"
            tabIndex={0}
            aria-label={`Where song ${n + 1} begins`}
            aria-valuemin={0}
            aria-valuemax={Math.round(long)}
            aria-valuenow={Math.round(from)}
            aria-valuetext={formatClock(from)}
            className={`side-split__cut${held === n ? ' is-held' : ''}`}
            style={{ left: place(from) }}
            onClick={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
            {...drag(n)}
        ><span>{n + 1}</span></div>)}
    </div></Hint>;
}

/** Which song is heard now, by its number, or -1. */
function useHeardSong(parts: ReadonlyArray<{ from: number; to: number }>, long: number): number {
    const on = useHearing(({ id }) => id === HEARD);
    const [song, setSong] = useState(-1);
    useEffect(() => {
        if (!on) return;
        const stop = everyFrame(() => {
            const at = heardOf() * long;
            setSong(parts.findIndex(({ from, to }) => at >= from - 0.05 && at < to));
            return false;
        });
        return () => {
            stop();
            setSong(-1);
        };
    }, [on, parts, long]);
    return song;
}

/** Where it is heard, moved past React on every frame. */
function Playhead() {
    const ref = useRef<HTMLDivElement>(null);
    useEffect(() => everyFrame(() => {
        if (ref.current) ref.current.style.left = `${(heardOf() * 100).toFixed(2)}%`;
        return false;
    }), []);
    return <div ref={ref} className="side-split__head" />;
}
