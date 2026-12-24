/**
 * The artists a person plays most, and where each of them takes money
 * themselves, in the library's place. The bar behind a name is how much they
 * were heard beside the first. One press opens their own page; what is paid
 * there is between the two of them, and Openjammer neither sees nor takes any
 * of it.
 *
 * An amount that is typed is shared by how much each was played. What was heard
 * elsewhere stands apart, as its own list (`listStore`, those that say how
 * often).
 */

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Button, Chip, Hint, IconButton, IconCheck, IconPlus, Input, List, ListRow, PanelHeader, Spinner } from '@openjammer/oj-ui';
import { openExternal } from '../../ai/tauri';
import { songsHeard } from '../../artists/countPlays';
import { amountOf, loadPaying, sayAmount, sayPage, sayPaid, usePaying, wasPaid } from '../../artists/paying';
import { artistKey, placeOf, placesOf, type Artist, type Place } from '../../artists/places';
import { heardSince, loadPlays, monthOf, usePlays, whoIsWho } from '../../artists/plays';
import { ranked, shared, type Ranked } from '../../artists/ranking';
import { keptBytes } from '../../core/audition';
import { useCoreLibraryPanel } from '../../core/coreLibraryPanel';
import type { CoreSession } from '../../core/CoreSession';
import { HINTS } from '../../hints';
import { loadLists, useListStore } from '../../store/listStore';
import { Beside } from '../Beside/Beside';
import { EmptyCue } from '../Nodes/EmptyCue';
import './ArtistsPanel.css';

/** Less than this was no more than a look, in seconds. */
const LEAST = 60;
/** So many are shown, and for so many of them it is found out where they are paid. */
const [SHOWN, SOUGHT] = [100, 30];

/** So long it waits before it asks again what nobody answered, in milliseconds. */
const AGAIN = 20_000;

const PERIODS = [{ name: 'Month', since: (now: string) => now }, { name: 'Year', since: (now: string) => now.slice(0, 4) }, { name: 'All', since: () => '' }] as const;

function timeText(seconds: number): string {
    const minutes = Math.round(seconds / 60);
    const hours = Math.floor(minutes / 60);
    return [...(hours ? [`${hours} h`] : []), ...(minutes % 60 || !hours ? [`${minutes % 60} min`] : [])].join(' ');
}

/** Find out who the artists are, one after the other, the one played most first. */
function useArtists(rows: readonly Ranked[]): Readonly<Record<string, readonly Artist[]>> {
    const [known, setKnown] = useState<Readonly<Record<string, readonly Artist[]>>>({});
    useEffect(() => {
        let open = true;
        void (async () => {
            for (let left = rows.slice(0, SOUGHT); left.length; await new Promise((done) => { setTimeout(done, AGAIN); })) {
                const again: Ranked[] = [];
                for (const row of left) {
                    if (!open) return;
                    const artists = await placesOf(row.name, row.titles).catch(() => null);
                    if (!open) return;
                    if (!artists) again.push(row);
                    // Where it cannot be asked now, a person can say it meanwhile.
                    setKnown((had) => ({ ...had, [row.key]: artists ?? had[row.key] ?? [] }));
                }
                left = again;
            }
        })();
        return () => { open = false; };
    }, [rows]);
    return known;
}

const close = () => useCoreLibraryPanel.getState().close();
const NONE: readonly Place[] = [];

export function ArtistsPanel({ session }: { session: CoreSession }) {
    const plays = usePlays();
    const lists = useListStore((state) => state.lists);
    const { pages, paid, amount } = usePaying();
    const [shows, setShows] = useState<string>('Month');
    const [current, setCurrent] = useState<string | null>(null);
    const box = useRef<HTMLDivElement>(null);
    const [now] = useState(() => monthOf(new Date()));

    useEffect(() => {
        void loadPaying();
        void loadLists();
        void loadPlays().then(() => {
            // A song's file may be large: it is not read in the middle of a set.
            if (!songsHeard(session).size) return whoIsWho((hash) => keptBytes(session, hash));
        });
    }, [session]);

    const elsewhere = useMemo(() => Object.values(lists).filter(({ songs }) => songs.some(({ times, artist }) => times && artist)).sort((a, b) => b.at - a.at), [lists]);
    const list = elsewhere.find(({ id }) => id === shows);
    const since = PERIODS.find(({ name }) => name === shows)?.since(now) ?? '';
    const heard = useMemo(() => (list ? list.songs.map(({ artist, title, times = 0 }) => ({ artist, title, much: times })).filter(({ much }) => much > 0) : heardSince(plays, since)), [list, plays, since]);
    const raw = useMemo(() => ranked(heard).filter(({ much }) => list || much >= LEAST).slice(0, SHOWN), [heard, list]);
    const known = useArtists(raw);
    const rows = useMemo(() => ranked(heard, known).filter(({ much }) => list || much >= LEAST).slice(0, SHOWN), [heard, known, list]);
    const places = useMemo(() => {
        const found = new Map(Object.values(known).flat().map((artist) => [artistKey(artist.name), artist.places] as const));
        // A name on a file may be written in another way than on the record.
        for (const [key, artists] of Object.entries(known)) if (artists.length === 1) found.set(key, artists[0]!.places);
        return new Map(rows.map(({ key }) => {
            const own = pages[key] ? placeOf('home', pages[key]) : null;
            const theirs = found.get(key) ?? NONE;
            return [key, own ? [own, ...theirs.filter(({ url }) => url !== own.url)] : theirs] as const;
        }));
    }, [rows, known, pages]);
    /** Those it is still being found out of. They have their part already, or everybody else's would shrink as they come. */
    const sought = useMemo(() => rows.slice(0, SOUGHT).filter(({ key }) => !places.get(key)?.length && !Object.hasOwn(known, key)).map(({ key }) => key), [rows, places, known]);
    const parts = useMemo(() => shared(amountOf(amount), rows.filter(({ key }) => places.get(key)?.length || sought.includes(key))), [amount, rows, places, sought]);
    const at = Math.max(0, rows.findIndex(({ key }) => key === current));
    const chosen = rows.find(({ key }) => key === current);

    const go = (to: number) => {
        const row = rows[Math.max(0, Math.min(rows.length - 1, to))];
        if (!row) return;
        setCurrent(row.key);
        requestAnimationFrame(() => box.current?.querySelector<HTMLElement>('[role="option"][tabindex="0"]')?.focus());
    };
    const onKey = (event: KeyboardEvent) => {
        // A button in a row has keys of its own.
        if (!(event.target instanceof HTMLElement) || event.target.role !== 'option') return;
        const page = rows[at] && places.get(rows[at].key)?.[0];
        const does = { ArrowDown: () => go(at + 1), ArrowUp: () => go(at - 1), Home: () => go(0), End: () => go(rows.length - 1), Enter: () => (page ? void openExternal(page.url) : go(at)) }[event.key];
        if (!does || event.ctrlKey || event.metaKey || event.altKey) return;
        event.preventDefault();
        event.stopPropagation();
        does();
    };

    return <Beside ref={box} label="Artists" size="form" className="artists" onClose={close}>
        <PanelHeader title="Artists" onBack={() => useCoreLibraryPanel.getState().showArtists(false)} backLabel="Library" onClose={close} />
        <div className="artists__over">
            <div className="artists__tags" role="group" aria-label="Heard when">
                {PERIODS.map(({ name }) => <button key={name} type="button" className="artists__tag" aria-pressed={shows === name} onClick={() => setShows(name)}><Chip pressed={shows === name}>{name}</Chip></button>)}
                {elsewhere.map(({ id, name }) => <Hint key={id} {...HINTS.artistsElsewhere} describe={false}><button type="button" className="artists__tag" aria-pressed={shows === id} onClick={() => setShows(id)}><Chip pressed={shows === id}>{name}</Chip></button></Hint>)}
            </div>
            {rows.length > 0 && <Hint {...HINTS.artistShare} describe={false}><label className="artists__share">Share<Input mono inputMode="decimal" placeholder="0" value={amount} aria-invalid={amount.trim() !== '' && !amountOf(amount) ? true : undefined} onKeyDown={(event) => event.key !== 'Escape' && event.stopPropagation()} onChange={(event) => sayAmount(event.target.value)} /></label></Hint>}
        </div>
        {rows.length === 0 && <div className="artists__empty"><EmptyCue glyph="♪" words={HINTS.artists}>Play a song</EmptyCue></div>}
        {rows.length > 0 && <List role="listbox" aria-label="Artists you play most" className="artists__list" onKeyDown={onKey}>
            {rows.map((row, n) => {
                const [page] = places.get(row.key) ?? NONE;
                const part = parts.get(row.key);
                const done = wasPaid(paid[row.key], since);
                return <ListRow
                    key={row.key}
                    role="option"
                    tabIndex={n === at ? 0 : -1}
                    selected={row.key === current}
                    className="artist-row"
                    data-artist={row.name}
                    onClick={() => setCurrent(row.key)}
                    actions={<>
                        {done ? <Chip tone="success" glyph={<IconCheck size={12} />}>Paid</Chip> : part !== undefined && <span className="artist-row__part">{Number.isInteger(part) ? part : part.toFixed(2)}</span>}
                        {page ? <Button className="artist-row__page" tabIndex={-1} hint={HINTS.artistPage} aria-label={`${page.name} of ${row.name}`} onClick={() => void openExternal(page.url)}><span>{page.name}</span></Button>
                            : sought.includes(row.key) ? row.key === sought[0] && <Spinner size={14} aria-label="Looking" />
                                : <IconButton tabIndex={-1} label={`Add a page of ${row.name}`} hint={HINTS.artistLink} icon={<IconPlus size={14} />} />}
                    </>}
                >
                    <span className="artist-row__bar" style={{ width: `${(100 * row.much) / rows[0]!.much}%` }} aria-hidden="true" />
                    <span className="artist-row__who"><span className="artist-row__name">{row.name}</span><span className="artist-row__much">{list ? `${Math.round(row.much)}×` : timeText(row.much)}</span></span>
                </ListRow>;
            })}
        </List>}
        {chosen && <About key={chosen.key} row={chosen} places={places.get(chosen.key) ?? NONE} page={pages[chosen.key] ?? ''} paid={wasPaid(paid[chosen.key], since)} />}
    </Beside>;
}

/** Of the chosen artist: their other pages, one that a person gives, and whether they were paid. */
function About({ row, places, page, paid }: { row: Ranked; places: readonly Place[]; page: string; paid: boolean }) {
    /** What is being typed, or null while nothing is. */
    const [typed, setTyped] = useState<string | null>(null);
    const [wrong, setWrong] = useState(false);
    const end = (said: string | null) => {
        const place = said?.trim() ? placeOf('home', said) : null;
        setWrong(Boolean(said?.trim()) && !place);
        if (said?.trim() && !place) return;
        setTyped(null);
        if (said !== null && (place?.url ?? '') !== page) sayPage(row.key, place?.url ?? null);
    };
    return <div className="artists__about">
        {places.length > 1 && <div className="artists__pages">{places.slice(1).map(({ name, url }) => <Button key={url} variant="link" hint={HINTS.artistPage} onClick={() => void openExternal(url)}>{name}</Button>)}</div>}
        <div className="artists__say">
            <Hint {...HINTS.artistLink} describe={false}><Input
                autoFocus={!places.length}
                aria-label={`Page of ${row.name}`}
                aria-invalid={wrong || undefined}
                placeholder="Their own page"
                value={typed ?? page}
                onChange={(event) => { setTyped(event.target.value); setWrong(false); }}
                onBlur={() => end(typed)}
                onKeyDown={(event) => {
                    event.stopPropagation();
                    if (event.key === 'Enter') end(typed);
                    if (event.key === 'Escape') { setTyped(null); setWrong(false); }
                }}
            /></Hint>
            <IconButton label={`Paid ${row.name}`} hint={HINTS.artistPaid} aria-pressed={paid} className={paid ? 'is-paid' : undefined} icon={<IconCheck size={16} />} onClick={() => sayPaid(row.key, paid ? null : Date.now())} />
        </div>
    </div>;
}
