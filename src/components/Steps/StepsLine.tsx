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
 * A mark stands where the project stands.
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { Hint, IconClose } from '@openjammer/oj-ui';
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
import { spotsOf, type Spot } from './spots';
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
    const { spots, width } = useMemo(
        () => spotsOf(recipe.steps, recipe.startName, undefined, subject ? (step) => toldOf(step, subject.id, subject.kind, kinds) : undefined),
        // eslint-disable-next-line react-hooks/exhaustive-deps -- as above
        [recipe, turn, subject, kinds],
    );
    /** Whose story it is stands before the first step. */
    const edge = subject ? 180 : EDGE;
    const [looked, setLooked] = useState<number | null>(null);
    /** Where the mark is while a hand draws it. */
    const [drawn, setDrawn] = useState<Spot | null>(null);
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

    // The mark is in sight when the line comes out and whenever it goes on.
    useLayoutEffect(() => {
        const box = scroller.current;
        if (!box) return;
        const at = edge + standing.x + standing.width;
        if (at < box.scrollLeft + 80 || at > box.scrollLeft + box.clientWidth - 80) box.scrollLeft = at - box.clientWidth * (recipe.at === null ? 0.92 : 0.5);
        setSeen({ left: box.scrollLeft, width: box.clientWidth });
    }, [standing, recipe, edge]);

    // A wheel goes along the line. React's own wheel handler cannot keep the page from scrolling.
    useEffect(() => {
        const box = scroller.current;
        if (!box) return;
        const along = (event: WheelEvent) => {
            if (event.ctrlKey) return;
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
        if (id !== null) setLooked(id);
        else rest.current = setTimeout(() => setLooked(null), REST);
    };

    const nearest = (clientX: number): Spot => {
        const box = scroller.current!;
        const x = clientX - box.getBoundingClientRect().left + box.scrollLeft - edge;
        return spots.reduce((best, spot) => (Math.abs(spot.x + spot.width - x) < Math.abs(best.x + best.width - x) ? spot : best));
    };
    const go = (spot: Spot) => void keeper.go(spot === spots.at(-1) ? null : spot.id);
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
        if (!way || (event.target as HTMLElement).closest('input')) return;
        event.preventDefault();
        event.stopPropagation();
        const from = spots.findIndex((spot) => spot.id === (chosen ?? stop));
        const to = spots[Math.max(0, Math.min(spots.length - 1, from + way))]!;
        choose(to.id);
        const box = scroller.current!;
        const x = edge + to.x;
        if (x < box.scrollLeft + 40 || x > box.scrollLeft + box.clientWidth - 80) box.scrollLeft = x - box.clientWidth / 2;
        requestAnimationFrame(() => box.querySelector<HTMLElement>(`[data-step="${to.id}"]`)?.focus({ preventScroll: true }));
    };

    const shown = drawn?.id ?? looked ?? chosen;
    const spot = shown === null ? undefined : spots.find((one) => one.id === shown);
    const seenStep = spot?.step ?? null;
    /** What was done there, and the moment that shows it. */
    const says = useMemo(() => {
        if (!spot) return null;
        return seenStep ? tell(recipe, seenStep, kinds, spot.about.ids) : { text: recipe.startName ?? 'How it began', ids: [], at: 0 };
        // eslint-disable-next-line react-hooks/exhaustive-deps -- as above
    }, [recipe, kinds, seenStep, spot, turn]);
    const at = says?.at ?? null;
    // Seen before it is painted, so that it is there with the hand.
    useLayoutEffect(() => {
        lookAt(at === null ? null : thenOf(recipe, at));
    }, [recipe, at, turn]);
    useEffect(() => () => lookAt(null), []);
    const marked = useMemo(() => (picked ? [picked] : (says?.ids ?? [])), [picked, says]);
    useLayoutEffect(() => (at === null ? undefined : showMarked(marked)), [at, marked]);
    useEffect(() => { if (chosen === null) setPicked(null); }, [chosen]);
    const looking = at !== null;
    useEffect(() => (looking ? shield(setPicked) : undefined), [looking]);
    const waiting = recipe.place(mark.id);
    const inSight = spots.filter((one) => one.x + one.width + edge > seen.left - 200 && one.x + edge < seen.left + seen.width + 200);

    /** The step Tab comes to: the chosen one or where the project stands, while that is in sight. */
    const stop = [chosen ?? standing.id, inSight[0]?.id].find((id) => inSight.some((one) => one.id === id));

    return (
        <section className="oj-steps" aria-label="History" onKeyDown={keys}>
            <div ref={scroller} className="oj-steps__line" onScroll={(event) => setSeen({ left: event.currentTarget.scrollLeft, width: event.currentTarget.clientWidth })}>
                <div className="oj-steps__run" style={{ width: width + 2 * edge }}>
                    {inSight.map((one) => {
                        const { step } = one;
                        const name = one.words?.name ? one.words.text : (step?.says ?? 'The start');
                        const small = one.width < 20;
                        const state = [
                            step?.off ? 'is-off' : '',
                            recipe.place(one.id) > waiting ? 'is-waiting' : '',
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
                                style={{ left: edge + one.x, width: one.width }}
                                aria-label={`${name}${step?.off ? ', taken out' : ''}`}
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
                    {keeper.mine && (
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
            {spot && says && (
                <LookCard
                    keeper={keeper}
                    step={seenStep}
                    says={says}
                    turn={turn}
                    kept={chosen === spot.id && !drawn}
                    picked={picked}
                    left={edge + spot.x + spot.width / 2 - seen.left}
                    onDone={() => { setPicked(null); setLooked(null); choose(null); }}
                />
            )}
            {looking && <Marks ids={marked} />}
        </section>
    );
}
