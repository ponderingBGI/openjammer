/**
 * Work that follows the patch, done once for many ops rather than once per op.
 *
 * An edit of this page is many ops (a hundred tracks bound are 1,101), and
 * work that reads the whole patch after each of them costs in proportion to
 * the square of the edit. As the canvas does (`coreGraph`'s echoes), an op
 * that echoes an edit still under way is followed when the edit ends
 * (`settled`), and at least every {@link SETTLED_OPS_EVERY_MS} while it goes
 * on, so a long edit is still seen to land; any other op (another client's,
 * a change the engine made) is followed in a microtask, so ops told together
 * are followed once.
 */

import type { CoreSession } from './CoreSession';

/** The longest an edit under way goes without its ops being followed. */
export const SETTLED_OPS_EVERY_MS = 250;

export interface SettledOps {
    /** An op was heard: `echoOfEdit` when it is the echo of an edit of this page still under way. */
    op(echoOfEdit: boolean): void;
    /** Do the work now when it is due (and not again until another op). */
    flush(): void;
    /** Stop: what is due is not done. */
    stop(): void;
}

/** Follow the ops `session` tells with `work`, once for many (see the module's comment). */
export function settledOps(session: Pick<CoreSession, 'on'>, work: () => void, everyMs: number = SETTLED_OPS_EVERY_MS): SettledOps {
    let due = false;
    let soon = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let stopped = false;
    const flush = () => {
        if (timer !== null) clearTimeout(timer);
        timer = null;
        if (!due || stopped) return;
        due = false;
        work();
    };
    const off = session.on('settled', flush);
    return {
        op(echoOfEdit) {
            if (stopped) return;
            due = true;
            if (echoOfEdit) {
                if (timer === null) timer = setTimeout(flush, everyMs);
                return;
            }
            if (soon) return;
            soon = true;
            queueMicrotask(() => {
                soon = false;
                flush();
            });
        },
        flush,
        stop() {
            stopped = true;
            if (timer !== null) clearTimeout(timer);
            timer = null;
            off();
        },
    };
}
