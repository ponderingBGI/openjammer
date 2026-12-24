/**
 * The steps of the project in a line under the top bar, oldest first, each a
 * small picture of what was done. A mark stands where the project stands:
 * drawn back, the project is as it was then and the later steps wait; drawn
 * forward, they apply again on top of whatever was changed there.
 *
 * A hand that rests on a step sees the moment (`MomentCard`); a press keeps it
 * there, to take something from it or to change what was done.
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { Hint } from '@openjammer/oj-ui';
import { HINTS } from '../../hints';
import { useGraphStore } from '../../store/graphStore';
import { useSteps } from '../../steps/view';
import { MomentCard } from './MomentCard';
import { StepGlyph } from './StepGlyph';
import { spotsOf, type Spot } from './spots';
import './StepsLine.css';

/** The room before the first step and behind the last. */
const EDGE = 24;
/** How long a hand rests on a step before its moment is worked out, in milliseconds. */
const REST = 90;

const FlagGlyph = () => (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
        <path d="M4 14V2.5h8.2L10 5.6l2.2 3.1H4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
);

export function StepsLine() {
    const keeper = useSteps((s) => s.keeper)!;
    const turn = useSteps((s) => s.turn);
    const chosen = useSteps((s) => s.chosen);
    const { choose, close } = useSteps.getState();
    const cards = useGraphStore((s) => s.selectedNodeIds);
    const { recipe } = keeper;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the recipe changes in place; `turn` says when
    const { spots, width } = useMemo(() => spotsOf(recipe.steps), [recipe, turn]);
    const [looked, setLooked] = useState<number | null>(null);
    /** Where the mark is while a hand draws it. */
    const [drawn, setDrawn] = useState<Spot | null>(null);
    const scroller = useRef<HTMLDivElement>(null);
    const [seen, setSeen] = useState({ left: 0, width: window.innerWidth });
    const rest = useRef<ReturnType<typeof setTimeout> | null>(null);

    // Each step a card is about, by the card or by the group it is one of.
    const about = useMemo(() => {
        if (!cards.size) return null;
        const { nodes } = keeper.recipe.now().patch;
        return new Set([...cards].flatMap((id) => [id, ...(nodes.has(id) ? [`kind:${nodes.get(id)!.kind}`] : [])]));
        // eslint-disable-next-line react-hooks/exhaustive-deps -- as above
    }, [cards, keeper, turn]);

    /** The last step a person sees at or before where the project stands. */
    const standing = useMemo(() => {
        if (recipe.at === null) return spots.at(-1)!;
        const place = recipe.place(recipe.at);
        return spots.filter((spot) => recipe.place(spot.id) <= place).at(-1)!;
        // eslint-disable-next-line react-hooks/exhaustive-deps -- as above
    }, [recipe, spots, turn]);
    const mark = drawn ?? standing;
    const markAt = EDGE + mark.x + mark.width + 1;

    // The mark is in sight when the line comes out and whenever it goes on.
    useLayoutEffect(() => {
        const box = scroller.current;
        if (!box) return;
        const at = EDGE + standing.x + standing.width;
        if (at < box.scrollLeft + 80 || at > box.scrollLeft + box.clientWidth - 80) box.scrollLeft = at - box.clientWidth * (recipe.at === null ? 0.92 : 0.5);
        setSeen({ left: box.scrollLeft, width: box.clientWidth });
    }, [standing, recipe]);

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

    // Escape lets go of the moment first, then of the line.
    useEffect(() => {
        const key = (event: globalThis.KeyboardEvent) => {
            if (event.key !== 'Escape' || event.defaultPrevented) return;
            const inside = scroller.current?.parentElement?.contains(document.activeElement);
            if (!inside && (document.activeElement?.closest('input, textarea, [contenteditable], [role="dialog"], [role="menu"]') || document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]'))) return;
            event.preventDefault();
            event.stopPropagation();
            if (useSteps.getState().chosen !== null) choose(null);
            else close();
        };
        window.addEventListener('keydown', key, true);
        return () => window.removeEventListener('keydown', key, true);
    }, [choose, close]);
    useEffect(() => () => { if (rest.current) clearTimeout(rest.current); }, []);

    const look = (id: number | null) => {
        if (rest.current) clearTimeout(rest.current);
        rest.current = setTimeout(() => setLooked(id), id === null ? REST * 2 : REST);
    };

    const nearest = (clientX: number): Spot => {
        const box = scroller.current!;
        const x = clientX - box.getBoundingClientRect().left + box.scrollLeft - EDGE;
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
        const way = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
        if (!way || (event.target as HTMLElement).closest('input')) return;
        event.preventDefault();
        event.stopPropagation();
        const from = spots.findIndex((spot) => spot.id === (chosen ?? standing.id));
        const to = spots[Math.max(0, Math.min(spots.length - 1, from + way))]!;
        choose(to.id);
        const box = scroller.current!;
        const x = EDGE + to.x;
        if (x < box.scrollLeft + 40 || x > box.scrollLeft + box.clientWidth - 80) box.scrollLeft = x - box.clientWidth / 2;
        requestAnimationFrame(() => box.querySelector<HTMLElement>(`[data-step="${to.id}"]`)?.focus({ preventScroll: true }));
    };

    const shown = drawn?.id ?? chosen ?? looked;
    const spot = shown === null ? undefined : spots.find((one) => one.id === shown);
    const waiting = recipe.place(mark.id);
    const inSight = spots.filter((one) => one.x + one.width + EDGE > seen.left - 200 && one.x + EDGE < seen.left + seen.width + 200);

    return (
        <section className="oj-steps" aria-label="History" onKeyDown={keys}>
            <div ref={scroller} className="oj-steps__line" onScroll={(event) => setSeen({ left: event.currentTarget.scrollLeft, width: event.currentTarget.clientWidth })}>
                <div className="oj-steps__run" style={{ width: width + 2 * EDGE }}>
                    {inSight.map((one) => {
                        const { step } = one;
                        const name = step?.name ?? step?.says ?? 'The start';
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
                                style={{ left: EDGE + one.x, width: one.width }}
                                aria-label={`${name}${step?.off ? ', taken out' : ''}`}
                                aria-pressed={chosen === one.id}
                                tabIndex={one.id === (chosen ?? standing.id) ? 0 : -1}
                                onPointerEnter={() => look(one.id)}
                                onPointerLeave={() => look(null)}
                                onClick={() => choose(chosen === one.id ? null : one.id)}
                            >
                                {one.words && <span className={one.words.name ? 'oj-steps__words is-name' : 'oj-steps__words'}>{one.words.text}</span>}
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
            {spot && (
                <MomentCard
                    key={chosen === spot.id ? 'kept' : 'looked'}
                    keeper={keeper}
                    spot={spot}
                    turn={turn}
                    kept={chosen === spot.id && !drawn}
                    here={spot.id === standing.id}
                    left={EDGE + spot.x + spot.width / 2 - seen.left}
                    onStep={choose}
                />
            )}
        </section>
    );
}
