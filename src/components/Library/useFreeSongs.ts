/** The free songs that fit the words of a search, as they are found. Nothing is asked while the add-on is out. */

import { useCallback, useEffect, useRef, useState } from 'react';
import { archive } from '../../songs/archive';
import type { FreeSong } from '../../songs/freeSongs';

/** After the last letter it waits so long, in milliseconds, before it asks. */
const REST = 250;
/** So many songs are looked for before it waits until the list is walked down to them. */
const AT_ONCE = 24;

export interface Found {
    /** What these songs were found for: the words before the last ones, until the first new song is here. */
    words: string;
    songs: readonly FreeSong[];
    /** `looking` for more, `more` when there may be, `end` when that was all, `failed` when the web is not there. */
    state: 'looking' | 'more' | 'end' | 'failed';
}

/** What was found for some words, or null while nothing is looked for. `more` brings the next ones, when the end of the list is near. */
export function useFreeSongs(words: string | null): { found: Found | null; more: () => void } {
    const [found, setFound] = useState<Found | null>(null);
    const finding = useRef<{ words: string; songs: AsyncGenerator<readonly FreeSong[], void>; busy: boolean } | null>(null);

    const more = useCallback(() => {
        const now = finding.current;
        if (!now || now.busy) return;
        // Past the end, and after a failure, it stays so: nothing is asked again.
        now.busy = true;
        const { words: sought, songs } = now;
        const put = (state: Found['state'], next: readonly FreeSong[] = []) => {
            if (finding.current === now) setFound((had) => ({ words: sought, songs: [...(had?.words === sought ? had.songs : []), ...next], state }));
        };
        setFound((had) => ({ words: '', songs: [], ...had, state: 'looking' }));
        void (async () => {
            try {
                for (let count = 0; count < AT_ONCE;) {
                    const { done, value } = await songs.next();
                    if (done) return put('end');
                    count += value.length;
                    put('looking', value);
                }
                now.busy = false;
                put('more');
            } catch {
                put('failed');
            }
        })();
    }, []);

    useEffect(() => {
        if (words === null) return;
        const stop = new AbortController();
        const timer = setTimeout(() => {
            finding.current = { words, songs: archive.find(words, stop.signal), busy: false };
            more();
        }, REST);
        return () => {
            clearTimeout(timer);
            stop.abort();
            finding.current = null;
        };
    }, [words, more]);

    return { found: words === null ? null : found, more };
}
