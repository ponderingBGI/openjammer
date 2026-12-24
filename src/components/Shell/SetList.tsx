/**
 * The set in the top bar of the desktop app: the song that plays and the one
 * that comes next, in sight all the time. A press on the next one goes on to
 * it; a press on the name opens the songs in their order.
 *
 * Without a set only the project's name is there, when a hand comes near.
 */

import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { Hint, IconButton, List, ListRow, Surface } from '@openjammer/oj-ui';
import { HINTS } from '../../hints';
import { inDesktopCore } from '../../core/coreSwitch';
import { useCoreRuntime } from '../../core/coreRuntime';
import { addSong, goToSong, isPatch, moveSong, removeSong, songBeside, useSetList, type SetSong } from '../../core/setList';
import { usePressedBy } from './usePressedBy';
import { useOtherProjects } from './otherProjects';
import './SetList.css';

/** The projects offered under the set. */
const OFFERED = 8;
/** How far a press moves before it carries the song, in pixels. */
const CARRIES = 4;

/** A project's name, from its patch: `My Song/My Song.oj` is `My Song`. */
const nameOf = (patch: string) => (patch.split(/[\\/]/).pop() ?? patch).replace(/\.oj$/, '');

const Arrow = () => (
    <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" focusable="false">
        <path d="M2.5 8h10M8.8 4.2 12.6 8l-3.8 3.8" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
);

const Cross = () => (
    <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" focusable="false">
        <path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
);

const Plus = () => (
    <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" focusable="false">
        <path d="M8 3v10M3 8h10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
);

/** The song that comes next, or the one that was pressed: filling up until its line. */
function NextSong({ song }: { song: SetSong }) {
    const ready = useSetList((s) => s.ready);
    const pressed = useSetList((s) => s.pressed?.id === song.id);
    const waits = useSetList((s) => s.waits);
    const failed = useSetList((s) => (s.failed?.id === song.id ? s.failed : null));
    const pad = usePressedBy().next;
    const hint = { ...HINTS.setNext, keys: [HINTS.setNext.keys, pad].filter(Boolean).join(' · ') };
    const is = failed ? 'failed' : pressed && waits ? 'waits' : pressed ? 'pressed' : ready?.id === song.id && !ready.opens ? 'ready' : 'opens';
    return (
        <Hint {...(failed ? { ...hint, explain: failed.why } : hint)}>
            <button
                type="button"
                className={`oj-setlist__next is-${is}`}
                style={waits && pressed ? ({ '--oj-set-wait': `${Math.max(0, waits.until - waits.from)}ms` } as CSSProperties) : undefined}
                aria-label={`Next song: ${song.name}`}
                aria-pressed={pressed}
                data-testid="set-next"
                data-press="next"
                onClick={() => goToSong(song)}
            >
                <Arrow />
                <span className="oj-setlist__title">{song.name}</span>
            </button>
        </Hint>
    );
}

/** Whether a key presses the row it is on, as it does a button; the song does not begin or stop with it. */
function presses(event: ReactKeyboardEvent): boolean {
    if (event.key !== 'Enter' && event.key !== ' ') return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
}

/** The songs in their order, which a drag changes, and what else could join them. */
function Songs({ now, done }: { now: SetSong; done: () => void }) {
    const songs = useSetList((s) => s.songs);
    const others = useOtherProjects().filter(({ id }) => !songs.some((song) => song.id === id));
    const [carried, setCarried] = useState<string | null>(null);
    const rows = useRef<HTMLDivElement | null>(null);
    // The hand that is down on a row: let go of when the songs close under it.
    const hand = useRef<AbortController | null>(null);
    useEffect(() => () => hand.current?.abort(), []);

    const press = (event: ReactPointerEvent<HTMLElement>, song: SetSong) => {
        if (event.button !== 0 || (event.target as Element).closest('button')) return;
        const from = event.clientY;
        let moved = false;
        hand.current?.abort();
        const down = new AbortController();
        hand.current = down;
        const move = (e: PointerEvent) => {
            if (!moved && Math.abs(e.clientY - from) < CARRIES) return;
            moved = true;
            setCarried(song.id);
            const list = [...(rows.current?.children ?? [])];
            // The place of the row the hand is over; past the last one, the end.
            const over = list.findIndex((row) => e.clientY < row.getBoundingClientRect().bottom);
            moveSong(song.id, over < 0 ? list.length - 1 : over);
        };
        const up = (e: PointerEvent) => {
            down.abort();
            setCarried(null);
            if (moved || e.type === 'pointercancel') return;
            goToSong(song);
            done();
        };
        const { signal } = down;
        window.addEventListener('pointermove', move, { signal });
        window.addEventListener('pointerup', up, { signal });
        window.addEventListener('pointercancel', up, { signal });
    };

    return (
        <>
            {songs.length > 0 && (
                <div ref={rows} role="list" aria-label="Songs of the set" className="oj-list oj-setlist__songs">
                    {songs.map((song, at) => (
                        <ListRow
                            key={song.id}
                            role="listitem"
                            current={song.id === now.id}
                            className={carried === song.id ? 'is-carried' : undefined}
                            tabIndex={0}
                            data-testid="set-song"
                            onPointerDown={(event) => press(event, song)}
                            onKeyDown={(event) => {
                                if (event.target !== event.currentTarget) return;
                                if (presses(event)) {
                                    goToSong(song);
                                    done();
                                } else if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
                                    event.preventDefault();
                                    event.stopPropagation();
                                    moveSong(song.id, at + (event.key === 'ArrowUp' ? -1 : 1));
                                } else if (event.key === 'Delete') {
                                    event.stopPropagation();
                                    removeSong(song.id);
                                }
                            }}
                            actions={<IconButton label={`Take ${song.name} out of the set`} icon={<Cross />} onClick={() => removeSong(song.id)} />}
                        >
                            {song.name}
                        </ListRow>
                    ))}
                </div>
            )}
            {others.length > 0 && (
                <List aria-label="Add to the set" className="oj-setlist__others">
                    {others.slice(0, OFFERED).map(({ id, name }) => (
                        <ListRow
                            key={id}
                            role="listitem"
                            tabIndex={0}
                            data-testid="set-add"
                            aria-label={`Add ${name} to the set`}
                            onClick={() => addSong({ id, name }, now)}
                            onKeyDown={(event) => { if (presses(event)) addSong({ id, name }, now); }}
                            actions={<Plus />}
                        >
                            {name}
                        </ListRow>
                    ))}
                </List>
            )}
        </>
    );
}

export function SetList() {
    const patch = useCoreRuntime((s) => s.engine?.patch);
    const songs = useSetList((s) => s.songs);
    const last = useSetList((s) => s.last);
    const pressed = useSetList((s) => s.pressed);
    const [open, setOpen] = useState(false);
    const wrap = useRef<HTMLDivElement | null>(null);

    useEffect(() => {
        if (!open) return undefined;
        const away = (event: PointerEvent) => { if (!wrap.current?.contains(event.target as Node)) setOpen(false); };
        const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
        document.addEventListener('pointerdown', away);
        document.addEventListener('keydown', escape);
        return () => {
            document.removeEventListener('pointerdown', away);
            document.removeEventListener('keydown', escape);
        };
    }, [open]);

    if (!inDesktopCore() || !patch) return null;
    const now = songs.find((song) => isPatch(song, patch)) ?? { id: patch, name: nameOf(patch) };
    const next = pressed ?? songBeside(songs, patch, last, 1);
    return (
        <div className={`oj-setlist${songs.length ? ' has-songs' : ''}`} ref={wrap}>
            <Hint {...HINTS.set}>
                <button type="button" className="oj-setlist__name" data-testid="set-name" aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen((v) => !v)}>
                    <span className="oj-setlist__title">{now.name}</span>
                </button>
            </Hint>
            {next && <NextSong key={next.id} song={next} />}
            {open && (
                <Surface elevation="overlay" radius="lg" className="oj-setlist__panel" role="dialog" aria-label="Set">
                    <Songs now={now} done={() => setOpen(false)} />
                </Surface>
            )}
        </div>
    );
}
