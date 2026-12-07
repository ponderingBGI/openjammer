/** A guard against the same work running twice at once (an export, a save). */

/**
 * Run `work` unless an earlier call of the returned function is still going:
 * a second export started meanwhile would pick the same free folder name and
 * the two would write into one folder. Answers false when it did not run.
 */
export function oneAtATime(work: () => Promise<void>): () => Promise<boolean> {
    let going = false;
    return async () => {
        if (going) return false;
        going = true;
        try {
            await work();
            return true;
        } finally {
            going = false;
        }
    };
}
