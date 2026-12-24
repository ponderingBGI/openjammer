/**
 * The set in the top bar: the song that plays and the one that comes next, in
 * sight all the time. A press on the next one goes on to it; a press on the
 * name steps back to the songs, where the set lies in its order (`Songs`).
 *
 * Without a set only the project's name is there, when a hand comes near.
 */

import type { CSSProperties } from 'react';
import { Hint } from '@openjammer/oj-ui';
import { HINTS } from '../../hints';
import { inDesktopCore, inWebCore } from '../../core/coreSwitch';
import { useCoreRuntime } from '../../core/coreRuntime';
import { goToSong, isPatch, songBeside, useSetList, type SetSong } from '../../core/setList';
import { useWebProject } from '../../core/web/webProjectStore';
import { openSongs } from '../Songs/door';
import { usePressedBy } from './usePressedBy';
import './SetList.css';

/** A project's name, from its patch: `My Song/My Song.oj` is `My Song`. */
const nameOf = (patch: string) => (patch.split(/[\\/]/).pop() ?? patch).replace(/\.oj$/, '');

const Arrow = () => (
    <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" focusable="false">
        <path d="M2.5 8h10M8.8 4.2 12.6 8l-3.8 3.8" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
);

/** The song that comes next, or the one that was pressed: filling up until its line. */
function NextSong({ song }: { song: SetSong }) {
    const ready = useSetList((s) => s.ready);
    const pressed = useSetList((s) => s.pressed?.id === song.id);
    const waits = useSetList((s) => s.waits);
    const failed = useSetList((s) => (s.failed?.id === song.id ? s.failed : null));
    const pad = usePressedBy().next;
    // A page makes no song ready: it opens it at once, anew.
    const page = inWebCore();
    const hint = { ...(page ? HINTS.setNextPage : HINTS.setNext), keys: [HINTS.setNext.keys, pad].filter(Boolean).join(' · ') };
    const is = failed ? 'failed' : pressed && waits ? 'waits' : pressed ? 'pressed' : page || (ready?.id === song.id && !ready.opens) ? 'ready' : 'opens';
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

export function SetList() {
    const patch = useCoreRuntime((s) => s.engine?.patch);
    const page = useWebProject((s) => s.id);
    const pageName = useWebProject((s) => s.name);
    const songs = useSetList((s) => s.songs);
    const last = useSetList((s) => s.last);
    const pressed = useSetList((s) => s.pressed);

    const plays = (inWebCore() ? page : patch) ?? null;
    if ((!inDesktopCore() && !inWebCore()) || !plays) return null;
    const name = songs.find((song) => isPatch(song, plays))?.name ?? (inWebCore() ? pageName ?? '' : nameOf(plays));
    const next = pressed ?? songBeside(songs, plays, last, 1);
    return (
        <div className={`oj-setlist${songs.length ? ' has-songs' : ''}`}>
            <Hint {...HINTS.songs}>
                <button type="button" className="oj-setlist__name" data-testid="set-name" onClick={openSongs}>
                    <span className="oj-setlist__title">{name}</span>
                </button>
            </Hint>
            {next && <NextSong key={next.id} song={next} />}
        </div>
    );
}
