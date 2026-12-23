import { useEditingContextStore } from '../../store/editingContextStore';

type Hand = Pick<PointerEvent, 'clientX' | 'clientY'>;

/** How near an edge the paper starts to move under the hand, and how far it goes there and far past it, in px of a 60th of a second. */
const EDGE = 28;
const AT_EDGE = 8;
const MOST = 22;
/** It picks up speed for two seconds, to three times as fast, so far away is not long away. */
const FASTER_MS = 1000;
const FASTER = 2;
/** A page that was away for a while goes on from where it was, and does not jump. */
const LONGEST_FRAME_MS = 250;
/** A hand that took something beside an edge has to pull towards it first. */
const PULL = 4;

/** How fast the paper moves for a hand at `at`, between the edges `start` and `end`: faster the nearer, and faster still past them. */
export function edgeSpeed(at: number, start: number, end: number): number {
    const past = Math.max(start + EDGE - at, at - (end - EDGE), 0);
    return Math.min(MOST, past <= EDGE ? past / EDGE * AT_EDGE : AT_EDGE + (past - EDGE) * 0.18) * (at < (start + end) / 2 ? -1 : 1);
}

/**
 * The timeline goes along while something is held at its edge, for as long as
 * it is held there. `press` is where the hand went down; `axes` where the
 * paper may go, and `when` tells whether it may now. For
 * {@link ownPointerGesture}, which every drag has.
 */
export const scrollAtEdge = (press: Hand & { target: EventTarget | null }, axes: 'x' | 'xy', when = () => true) => (moved: () => void) => {
    const field = (press.target as Element | null)?.closest<HTMLElement>('.arrangement-scroll');
    const { clientX, clientY } = press;
    let hand: Hand = { clientX, clientY };
    let frame: number | null = null;
    let last = 0;
    let since = 0;
    /** What a browser that scrolls by whole pixels still owes. */
    const owed = { scrollLeft: 0, scrollTop: 0 };

    const speeds = () => {
        if (!when()) return { scrollLeft: 0, scrollTop: 0 };
        const box = field!.getBoundingClientRect();
        // The headers and the ruler stand in front of the paper.
        const styles = getComputedStyle(field!);
        const inFront = (name: string) => parseFloat(styles.getPropertyValue(name)) || 0;
        const pulled = (speed: number, by: number) => (speed * by > 0 && Math.abs(by) >= PULL ? speed : 0);
        return {
            scrollLeft: pulled(edgeSpeed(hand.clientX, box.left + inFront('--arrangement-header-width'), box.right), hand.clientX - clientX),
            scrollTop: axes === 'xy' ? pulled(edgeSpeed(hand.clientY, box.top + inFront('--arrangement-ruler-height'), box.bottom), hand.clientY - clientY) : 0,
        };
    };
    const go = (side: keyof typeof owed, by: number) => {
        const before = field![side];
        field![side] = before + by + owed[side];
        const went = field![side] - before;
        const left = by + owed[side] - went;
        owed[side] = Math.abs(left) < 1 ? left : 0;
        return went !== 0;
    };
    const tick = () => {
        const now = performance.now();
        const { scrollLeft, scrollTop } = speeds();
        if (!scrollLeft && !scrollTop) { frame = null; return; }
        const by = Math.min(LONGEST_FRAME_MS, now - last) / (1000 / 60) * (1 + Math.min(FASTER, (now - since) / FASTER_MS));
        last = now;
        const went = [go('scrollLeft', scrollLeft * by), go('scrollTop', scrollTop * by)].some(Boolean);
        if (went) {
            useEditingContextStore.setState({ followPlayhead: false });
            moved();
        }
        frame = requestAnimationFrame(tick);
    };

    return {
        /** The hand is at `at` now. */
        hold(at: Hand) {
            hand = { clientX: at.clientX, clientY: at.clientY };
            if (!field || frame !== null) return;
            const { scrollLeft, scrollTop } = speeds();
            if (!scrollLeft && !scrollTop) return;
            last = since = performance.now();
            frame = requestAnimationFrame(tick);
        },
        stop() {
            if (frame !== null) cancelAnimationFrame(frame);
            frame = null;
        },
    };
};
