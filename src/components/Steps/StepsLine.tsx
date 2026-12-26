/**
 * The steps of the project in a line under the top bar, oldest first, each a
 * small picture of what was done. A hand on one sees the project as it was
 * then, all of it, on the canvas and in the timeline (`look.ts`), and it is as
 * it is now again once the hand goes. A press stays there. Nothing is changed
 * until a button says so (`LookCard.tsx`).
 *
 * With a card chosen, today's or one of then, the line is the story of that
 * card: what was done to it, with its values.
 *
 * A mark stands where the project stands. Where somebody went back and worked
 * on, the project has more than one version: each other one branches off under
 * the line, and is looked at and gone to in the same way (`branches.ts`).
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { Hint, IconClose, Input } from '@openjammer/oj-ui';
import { HINTS } from '../../hints';
import { useGraphStore } from '../../store/graphStore';
import { lookAt } from '../../steps/look';
import { tell, toldOf } from '../../steps/tell';
import { thenOf } from '../../steps/then';
import { useSteps } from '../../steps/view';
import { shield, showMarked } from './looking';
import { Marks } from './Marks';
import { LookCard } from './LookCard';
import { PlayedLine } from './PlayedLine';
import { nodeName } from '../../engine/registry';
import { StepGlyph } from './StepGlyph';
import { bend, headOf, LANE, MAIN, MAIN_Y, treeOf, versionName, type Placed } from './branches';
import { spotsOf } from './spots';
import './StepsLine.css';

/** The room before the first step and behind the last. */
const EDGE = 24;
/** So long after the hand left a step the project is as it is now again: on the way to the next it stays, in milliseconds. */
const REST = 70;

const FlagGlyph = () => (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
        <path d="M4 14V2.5h8.2L10 5.6l2.2 3.1H4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
);

export function StepsLine() {
    const keeper = useSteps((s) => s.keeper)!;
    const turn = useSteps((s) => s.turn);
    const chosen = useSteps((s) => s.chosen);
    const { choose, stepOut } = useSteps.getState();
    const cards = useGraphStore((s) => s.selectedNodeIds);
    const { recipe } = keeper;
    const { session: { kinds } } = keeper;
    /** A card of the moment that is looked at. */
    const [picked, setPicked] = useState<string | null>(null);
    const [whole, setWhole] = useState(false);
    /** Whether the versions that were put away are drawn too. */
    const [all, setAll] = useState(false);
    const [renames, setRenames] = useState<string | null>(null);
    /** The card whose story the line is. */
    const told = picked ?? (cards.size === 1 && !whole ? [...cards][0]! : null);
    const subject = useMemo(() => {
        if (told === null) return null;
        // It may be gone today: what it was is said where it was made.
        const made = recipe.steps.flatMap(({ lines }) => lines).find((line) => line.startsWith(`node ${told} `))?.split(' ')[2];
        const kind = recipe.now().patch.nodes.get(told)?.kind ?? made;
        return kind && recipe.steps.some((step) => !step.quiet && toldOf(step, told, kind, kinds) !== null) ? { id: told, kind, name: nodeName(useGraphStore.getState().nodes.get(told) ?? { id: told, data: {} } as never) } : null;
        // eslint-disable-next-line react-hooks/exhaustive-deps -- the recipe changes in place; `turn` says when
    }, [told, recipe, kinds, turn]);
    useEffect(() => setWhole(false), [cards]);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- as above
    const tree = useMemo(() => treeOf(recipe, all), [recipe, turn, all]);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- as above
    const versions = useMemo(() => recipe.versions, [recipe, turn]);
    const here = versions.find(({ id }) => id === recipe.version)!;
    /** The version whose steps the line has: a story is told in the one that is looked at. */
    const [heldOn, setHeldOn] = useState<number | null>(null);
    // A step they have in common is seen in the one whose story is told.
    const shared = subject !== null && heldOn !== null && chosen !== null && versions.some(({ id }) => id === heldOn) && recipe.path(heldOn).some(({ id }) => id === chosen);
    const toldOn = chosen === null ? here.id : chosen < 0 ? -chosen : (tree.branches.find(({ spots }) => spots.some(({ id }) => id === chosen))?.version.id ?? (shared ? heldOn : here.id));
    if (toldOn !== heldOn) setHeldOn(toldOn);
    const story = useMemo(() => {
        if (!subject) return null;
        const line = spotsOf(recipe.path(toldOn), recipe.startName, undefined, (step) => toldOf(step, subject.id, subject.kind, kinds));
        return { width: line.width, main: line.spots.map((spot): Placed => ({ ...spot, version: toldOn, y: MAIN_Y, side: false })) };
        // eslint-disable-next-line react-hooks/exhaustive-deps -- as above
    }, [recipe, turn, subject, kinds, toldOn]);
    const spots = story?.main ?? tree.main;
    const branches = story ? [] : tree.branches;
    const width = story?.width ?? tree.width;
    const lanes = story ? 0 : tree.lanes;
    const several = !story && versions.length > 1;
    /** Whose story it is stands before the first step. */
    const edge = subject ? 180 : EDGE;
    const [looked, setLooked] = useState<number | null>(null);
    /** Where the mark is while a hand draws it. */
    const [drawn, setDrawn] = useState<Placed | null>(null);
    const scroller = useRef<HTMLDivElement>(null);
    const [seen, setSeen] = useState({ left: 0, width: window.innerWidth });
    const rest = useRef<ReturnType<typeof setTimeout> | null>(null);

    // Each step a card is about, by the card or by the group it is one of.
    const about = useMemo(() => {
        if (!cards.size || subject || whole) return null;
        const { nodes } = keeper.recipe.now().patch;
        return new Set([...cards].flatMap((id) => [id, ...(nodes.has(id) ? [`kind:${nodes.get(id)!.kind}`] : [])]));
        // eslint-disable-next-line react-hooks/exhaustive-deps -- as above
    }, [cards, keeper, turn, subject, whole]);

    /** The last step a person sees at or before where the project stands. */
    const standing = useMemo(() => {
        if (recipe.at === null) return spots.at(-1)!;
        const place = recipe.place(recipe.at);
        return spots.filter((spot) => recipe.place(spot.id) <= place).at(-1)!;
        // eslint-disable-next-line react-hooks/exhaustive-deps -- as above
    }, [recipe, spots, turn]);
    const mark = drawn ?? standing;
    const markAt = edge + mark.x + mark.width + 1;
    const lineEnd = edge + spots.at(-1)!.x + spots.at(-1)!.width;

    // What stands beside the canvas makes room for the branches.
    useLayoutEffect(() => {
        document.documentElement.style.setProperty('--oj-steps-lanes', String(lanes));
        return () => { document.documentElement.style.removeProperty('--oj-steps-lanes'); };
    }, [lanes]);

    // The mark is in sight when the line comes out and whenever it goes on.
    useLayoutEffect(() => {
        const box = scroller.current;
        if (!box) return;
        const at = edge + standing.x + standing.width;
        /** What is said behind it: the name of the version, or what comes next. */
        const room = several || recipe.at !== null ? Math.min(400, box.clientWidth / 2) : 80;
        if (at < box.scrollLeft + 80 || at > box.scrollLeft + box.clientWidth - room) box.scrollLeft = at - box.clientWidth + Math.max(room, box.clientWidth * (recipe.at === null ? 0.08 : 0.5));
        setSeen({ left: box.scrollLeft, width: box.clientWidth });
    }, [standing, recipe, edge, several]);

    // A wheel goes along the line. React's own wheel handler cannot keep the page from scrolling.
    useEffect(() => {
        const box = scroller.current;
        if (!box) return;
        const along = (event: WheelEvent) => {
            // More branches than there is room for: down goes to them.
            if (event.ctrlKey || (box.scrollHeight > box.clientHeight + 1 && Math.abs(event.deltaY) > Math.abs(event.deltaX) && !event.shiftKey)) return;
            event.preventDefault();
            box.scrollLeft += event.deltaX || event.deltaY;
        };
        box.addEventListener('wheel', along, { passive: false });
        return () => box.removeEventListener('wheel', along);
    }, []);

    // Another page may have written some down since this one last looked.
    useEffect(() => { if (!keeper.mine) void keeper.readAgain(); }, [keeper]);
    useEffect(() => () => { if (rest.current) clearTimeout(rest.current); }, []);

    const look = (id: number | null) => {
        if (rest.current) clearTimeout(rest.current);
        // A name that is being written stays with its moment.
        if (id !== null && document.activeElement?.closest('.oj-look input')) return;
        if (id !== null) setLooked(id);
        else rest.current = setTimeout(() => setLooked(null), REST);
    };

    const nearest = (clientX: number): Placed => {
        const box = scroller.current!;
        const x = clientX - box.getBoundingClientRect().left + box.scrollLeft - edge;
        return spots.reduce((best, spot) => (Math.abs(spot.x + spot.width - x) < Math.abs(best.x + best.width - x) ? spot : best));
    };
    const go = (spot: Placed) => void keeper.go(spot === spots.at(-1) ? null : spot.id);
    const grip = {
        onPointerDown: (event: PointerEvent<HTMLButtonElement>) => {
            if (event.button !== 0 || !keeper.mine) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            setDrawn(standing);
        },
        onPointerMove: (event: PointerEvent<HTMLButtonElement>) => {
            if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
            const box = scroller.current!;
            const { left, right } = box.getBoundingClientRect();
            // At the ends the line comes along.
            if (event.clientX > right - 40) box.scrollLeft += 16;
            else if (event.clientX < left + 40) box.scrollLeft -= 16;
            setDrawn(nearest(event.clientX));
        },
        onPointerUp: (event: PointerEvent<HTMLButtonElement>) => {
            if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
            const to = nearest(event.clientX);
            setDrawn(null);
            if (to !== standing) go(to);
        },
        onPointerCancel: () => setDrawn(null),
    };

    const keys = (event: KeyboardEvent) => {
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            stepOut();
            return;
        }
        const way = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
        const over = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
        if ((!way && !over) || (event.target as HTMLElement).closest('input')) return;
        event.preventDefault();
        event.stopPropagation();
        const lines: readonly (readonly Pick<Placed, 'id' | 'x'>[])[] = [spots, ...branches.map((branch) => [...branch.spots, { id: headOf(branch.version.id), x: branch.end }])];
        const on = Math.max(0, lines.findIndex((line) => line.some(({ id }) => id === (chosen ?? stop))));
        const from = Math.max(0, lines[on]!.findIndex(({ id }) => id === (chosen ?? stop)));
        const other = lines[on + over];
        const was = lines[on]![from]!;
        const to = way ? lines[on]![Math.max(0, Math.min(lines[on]!.length - 1, from + way))]! : other?.reduce((best, one) => (Math.abs(one.x - was.x) < Math.abs(best.x - was.x) ? one : best));
        if (!to) return;
        choose(to.id);
        // The pointer may still lie on another one.
        look(null);
        setLooked(null);
        const box = scroller.current!;
        const x = edge + to.x;
        if (x < box.scrollLeft + 40 || x > box.scrollLeft + box.clientWidth - 80) box.scrollLeft = x - box.clientWidth / 2;
        requestAnimationFrame(() => box.querySelector<HTMLElement>(`[data-step="${to.id}"]`)?.focus({ preventScroll: true }));
    };

    const shown = drawn?.id ?? looked ?? chosen;
    const branch = shown === null || shown >= 0 ? undefined : tree.branches.find(({ version }) => version.id === -shown);
    const spot = shown === null || branch ? undefined : [...spots, ...branches.flatMap((one) => one.spots)].find((one) => one.id === shown)
        // The story of a card has no such step: the moment stays.
        ?? (story ? [...tree.main, ...tree.branches.flatMap((one) => one.spots)].find((one) => one.id === shown) : undefined);
    const seenStep = spot?.step ?? null;
    const seenOn = branch?.version.id ?? spot?.version ?? here.id;
    /** What was done there, and the moment that shows it. */
    const says = useMemo(() => {
        if (branch) return { text: versionName(branch.version), ids: [], at: branch.version.last };
        if (!spot) return null;
        return seenStep ? tell(recipe, seenStep, kinds, spot.about.ids, seenOn) : { text: recipe.startName ?? 'How it began', ids: [], at: 0 };
        // eslint-disable-next-line react-hooks/exhaustive-deps -- as above
    }, [recipe, kinds, seenStep, spot, branch, seenOn, turn]);
    const at = says?.at ?? null;
    // Seen before it is painted, so that it is there with the hand.
    useLayoutEffect(() => {
        lookAt(at === null ? null : thenOf(recipe, at, seenOn));
    }, [recipe, at, seenOn, turn]);
    useEffect(() => () => lookAt(null), []);
    const marked = useMemo(() => (picked ? [picked] : (says?.ids ?? [])), [picked, says]);
    useLayoutEffect(() => (at === null ? undefined : showMarked(marked)), [at, marked]);
    useEffect(() => { if (chosen === null) setPicked(null); }, [chosen]);
    const looking = at !== null;
    useEffect(() => (looking ? shield(setPicked) : undefined), [looking]);
    const waiting = recipe.place(mark.id);
    const inSight = [...spots, ...branches.flatMap((one) => one.spots)].filter((one) => one.x + one.width + edge > seen.left - 200 && one.x + edge < seen.left + seen.width + 200);

    /** The step Tab comes to: the chosen one or where the project stands, while that is in sight. */
    const stop = [chosen ?? standing.id, inSight[0]?.id].find((id) => (id !== undefined && id < 0) || inSight.some((one) => one.id === id));
    const saidAt = branch ? edge + branch.end + 40 : spot ? edge + (story ? (story.main.filter((one) => recipe.place(one.id) <= recipe.place(spot.id)).at(-1) ?? spot).x : spot.x) + spot.width / 2 : 0;
    const height = MAIN + LANE * lanes;
    const keepName = () => {
        if (renames !== null && renames.trim() !== (here.name ?? '')) keeper.nameVersion(here.id, renames);
        setRenames(null);
    };

    return (
        <section className="oj-steps" aria-label="History" onKeyDown={keys}>
            <div ref={scroller} className="oj-steps__line" onScroll={(event) => setSeen({ left: event.currentTarget.scrollLeft, width: event.currentTarget.clientWidth })}>
                <div className="oj-steps__run" style={{ width: width + 2 * edge, height }}>
                    <svg className="oj-steps__lines" width={width + 2 * edge} height={height} aria-hidden="true">
                        {branches.map((one) => (
                            <path
                                // Drawn anew, and so seen to grow, when another one is the straight one.
                                key={`${one.version.id} of ${here.id}`}
                                className={`oj-steps__branch${seenOn === one.version.id && looking ? ' is-seen' : ''}${one.version.away ? ' is-away' : ''}`}
                                pathLength={1}
                                d={bend({ from: { x: edge + one.from.x, y: one.from.y }, y: one.y, end: edge + one.end })}
                            />
                        ))}
                        {!story && tree.next && <path className="oj-steps__branch is-next" d={bend({ from: { x: edge + tree.next.x, y: MAIN_Y }, y: tree.next.y, end: 0 })} />}
                        <path className="oj-steps__later" d={`M0 ${MAIN_Y}H${Math.max(lineEnd, several ? 0 : width + 2 * edge)}`} />
                        <path key={here.id} className="oj-steps__own" pathLength={1} d={`M0 ${MAIN_Y}H${recipe.at === null ? lineEnd : markAt}`} />
                    </svg>
                    {inSight.map((one) => {
                        const { step } = one;
                        const name = one.words?.name ? one.words.text : (step?.says ?? 'The start');
                        const small = one.width < 20;
                        const state = [
                            step?.off ? 'is-off' : '',
                            !one.side && recipe.place(one.id) > waiting ? 'is-waiting' : '',
                            one.side ? 'is-side' : '',
                            about && !(step && [...about].some((id) => one.about.ids.has(id))) ? 'is-aside' : '',
                            chosen === one.id ? 'is-chosen' : '',
                            small ? 'is-small' : '',
                        ].filter(Boolean).join(' ');
                        return (
                            <button
                                key={one.id}
                                type="button"
                                data-step={one.id}
                                className={`oj-steps__step ${state}`}
                                style={{ transform: `translate(${edge + one.x}px, ${one.y}px)`, width: one.width }}
                                aria-label={`${name}${step?.off ? ', taken out' : ''}${one.side ? `, ${versionName(versions.find(({ id }) => id === one.version)!)}` : ''}`}
                                aria-pressed={chosen === one.id}
                                tabIndex={one.id === stop ? 0 : -1}
                                onPointerEnter={() => look(one.id)}
                                onPointerLeave={() => look(null)}
                                onClick={() => choose(chosen === one.id ? null : one.id)}
                            >
                                {one.words && <span className={one.words.name ? 'oj-steps__words is-name' : 'oj-steps__words'} style={{ maxWidth: Math.ceil(one.words.width) + 6 }}>{one.words.text}</span>}
                                {!step ? <FlagGlyph /> : one.about.kind !== 'move' ? <StepGlyph kind={one.about.kind} /> : !small && <StepGlyph kind="song" />}
                            </button>
                        );
                    })}
                    {branches.map(({ version, y, end }) => {
                        const id = headOf(version.id);
                        return (
                            <div key={version.id} className="oj-steps__lane" style={{ top: y - LANE / 2, height: LANE }}>
                                <button
                                    type="button"
                                    data-step={id}
                                    className={`oj-steps__head${chosen === id ? ' is-chosen' : ''}${version.away ? ' is-away' : ''}`}
                                    style={{ marginLeft: edge + end }}
                                    aria-pressed={chosen === id}
                                    tabIndex={id === stop ? 0 : -1}
                                    onPointerEnter={() => look(id)}
                                    onPointerLeave={() => look(null)}
                                    onClick={() => choose(chosen === id ? null : id)}
                                >
                                    {versionName(version)}
                                </button>
                            </div>
                        );
                    })}
                    {!story && tree.next && (
                        <span className="oj-steps__next" style={{ transform: `translate(${edge + tree.next.x + 46}px, ${tree.next.y}px)` }}>
                            Your next change begins Version {Math.max(...versions.map(({ id }) => id)) + 1} here
                        </span>
                    )}
                    {several && (
                        <div className="oj-steps__here" style={{ transform: `translate(${lineEnd + 14}px, ${MAIN_Y}px)` }}>
                            {renames !== null ? (
                                <Input autoFocus value={renames} maxLength={60} aria-label="Name of this version" placeholder={`Version ${here.id}`} onChange={(event) => setRenames(event.currentTarget.value)} onBlur={keepName} onKeyDown={(event) => {
                                    event.stopPropagation();
                                    if (event.key === 'Enter') keepName();
                                    if (event.key === 'Escape') setRenames(null);
                                }} />
                            ) : <Hint {...HINTS.versionName}><button type="button" className="oj-steps__name" disabled={!keeper.mine} onClick={() => setRenames(here.name ?? '')}>{versionName(here)}</button></Hint>}
                            {(tree.folded > 0 || all) && (
                                <button type="button" className="oj-steps__more" aria-expanded={all} onClick={() => setAll(!all)}>
                                    {all ? 'Show fewer' : `${tree.folded} more`}
                                </button>
                            )}
                        </div>
                    )}
                    {keeper.mine && (!story || toldOn === here.id) && (
                        <Hint {...HINTS.stepMark}>
                            <button type="button" className={`oj-steps__mark${drawn ? ' is-drawn' : ''}`} style={{ transform: `translateX(${markAt}px)` }} aria-label="Where the project stands" tabIndex={-1} {...grip} />
                        </Hint>
                    )}
                </div>
            </div>
            <PlayedLine />
            {subject && (
                <button type="button" className="oj-steps__subject" aria-label={`Only ${subject.name}. Show everything`} onClick={() => { setPicked(null); setWhole(true); }}>
                    {subject.name}<IconClose />
                </button>
            )}
            {(spot || branch) && says && (
                <LookCard
                    key={shown}
                    keeper={keeper}
                    step={seenStep}
                    says={says}
                    version={versions.find(({ id }) => id === seenOn)!}
                    head={branch !== undefined}
                    turn={turn}
                    kept={chosen === shown && !drawn}
                    picked={picked}
                    left={saidAt - seen.left}
                    onDone={() => { setPicked(null); setLooked(null); choose(null); }}
                />
            )}
            {looking && <Marks ids={marked} />}
        </section>
    );
}
