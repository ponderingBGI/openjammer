/**
 * What the screen says about the core: the connection's state as a banner, and
 * each notice (a refused edit, a failing node, a problem) as a toast. Pure, so
 * the wording and the rules are tested without a browser.
 */

import type { CoreStatus } from './CoreSession';
import type { CoreNotice } from './coreGraph';
import { readCoreTarget } from './coreSwitch';
import type { DesktopEngineStatus } from './desktopEngine';

/** The banner for a state that is not "talking to the engine". */
interface CoreStatusView {
    tone: 'warning' | 'danger' | 'info';
    title: string;
    message: string;
    /**
     * Offer to paste a new door: the engine turned the word away, or it is not
     * answering at this door (started again on another port, the old one stays
     * unreachable). Retries go on until a new door is given.
     */
    askForDoor: boolean;
}

/**
 * The banner for a status, or null when nothing needs saying. In the desktop
 * app (`desktop`) the app hands the page each new door itself, so nobody is
 * asked to paste one.
 */
export function statusView(status: CoreStatus, detail?: string, desktop = false): CoreStatusView | null {
    switch (status) {
        case 'live':
        case 'idle':
            return null;
        case 'connecting':
            return { tone: 'info', title: 'Connecting to the engine', message: 'The patch shows once the engine answers.', askForDoor: false };
        case 'retrying':
            if (desktop) {
                return {
                    tone: 'warning',
                    title: 'Reconnecting to the engine',
                    message: `${detail ? `${capital(detail)}. ` : ''}Trying again; edits made until it answers are not kept.`,
                    askForDoor: false,
                };
            }
            return {
                tone: 'warning',
                title: 'Reconnecting to the engine',
                message: `${detail ? `${capital(detail)}. ` : ''}Trying again; edits made until it answers are not kept. If the engine was started again elsewhere, paste its new door.`,
                askForDoor: true,
            };
        case 'refused':
            if (desktop) {
                return {
                    tone: 'warning',
                    title: 'Reconnecting to the engine',
                    message: 'The app started the engine again, with a new word; the page takes it as soon as the app hands it over.',
                    askForDoor: false,
                };
            }
            return {
                tone: 'danger',
                title: 'The engine did not take this page’s word',
                message: 'It was probably started again, which makes a new word (and maybe a new port). Paste the line from the patch’s .ws file, or the new link.',
                askForDoor: true,
            };
        case 'closed':
            return { tone: 'info', title: 'Not connected to the engine', message: detail ? capital(detail) : 'The conversation was closed.', askForDoor: false };
    }
}

/** The banner for the desktop app's engine process, when it is not serving. */
interface DesktopEngineView {
    tone: 'warning' | 'danger' | 'info';
    title: string;
    message: string;
    /** The longer explanation, shown on hover over the banner. */
    hint?: string;
    /** Offer to start the engine again: the app gave up on it, or it runs in Safe Mode. */
    offerRestart: boolean;
    /** The words on that button. */
    restartLabel: string;
    /**
     * Offer to start it in Safe Mode, with its plugins and worker programs
     * held back: it crashed on its patch again and again, and was not in
     * Safe Mode already.
     */
    offerSafeMode: boolean;
}

/** What Safe Mode does, said beside its button. */
export const SAFE_MODE_HINT = 'Starts the engine with the patch’s plugins and worker programs held back, so you can fix the patch. Nothing in it is deleted.';

/** The name a person knows a patch by: its file name. */
export function patchName(path: string): string {
    return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/**
 * The banner for the app's engine (`?core=1&desktop=1`): null while it serves,
 * when the connection's own banner (`statusView`) speaks instead.
 */
export function desktopEngineView(engine: DesktopEngineStatus): DesktopEngineView | null {
    const name = engine.patch ? patchName(engine.patch) : 'the patch';
    const actions = { offerRestart: false, restartLabel: 'Start the engine again', offerSafeMode: false };
    switch (engine.state) {
        case 'running':
            if (!engine.safe) return null;
            return {
                tone: 'warning',
                title: 'Safe Mode',
                message: 'Plugins and worker programs are off.',
                hint: `${capital(name)} plays with its plugins and worker programs held back: plugin effects let the sound through, plugin instruments are silent and worker jobs do not run. Your edits save as usual. Start normally once you have removed or replaced what made it crash.`,
                ...actions,
                offerRestart: true,
                restartLabel: 'Start normally',
            };
        case 'starting':
            return {
                tone: 'info',
                title: 'Starting the engine',
                message: `Serving ${name}. A first start builds the patch’s kinds, which takes a moment.`,
                ...actions,
            };
        case 'restarting': {
            const seconds = Math.max(1, Math.round(engine.inMs / 1000));
            return {
                tone: 'warning',
                title: 'The engine stopped',
                message: `${capital(engine.reason)}. Starting it again ${engine.inMs === 0 ? 'now' : `in ${seconds} s (attempt ${engine.attempt} of ${engine.maxAttempts})`}. The patch stays on screen; edits made until it is back are not kept.`,
                ...actions,
            };
        }
        case 'gave-up': {
            // It crashed on its patch again and again: offer to start it with
            // what most often brings an engine down held back.
            const crashed = engine.attempts > 0;
            const offerSafeMode = crashed && !engine.safe;
            const said = crashed
                ? `${capital(engine.reason)}. It was started again ${engine.attempts} times${engine.safe ? ' in Safe Mode' : ''} and did not stay up.`
                : capital(engine.reason);
            return {
                tone: 'danger',
                title: 'The engine is not running',
                message: said,
                ...actions,
                offerRestart: true,
                offerSafeMode,
            };
        }
        case 'stopped':
            return { tone: 'info', title: 'The engine has stopped', message: `${name} is no longer served.`, ...actions };
        case 'missing':
            // Nothing to start again, and no other engine in its place.
            return {
                tone: 'danger',
                title: 'The engine is missing',
                message: 'Reinstall OpenJammer to bring it back.',
                hint: `${capital(engine.reason)}.`,
                ...actions,
            };
    }
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * A new door from what a person pastes: the `.ws` file's line
 * (`ws://127.0.0.1:41234 WORD`), a link with `?core=1&engine=…#WORD`, or a word
 * alone (same door). Null when it is none of these, or names another computer.
 */
export function parseDoor(text: string): { url?: string; word: string } | null {
    const said = text.trim();
    if (!said) return null;
    const line = said.match(/^(wss?:\/\/\S+)\s+(\S+)$/);
    if (line) {
        try {
            return readCoreTarget({ search: `?core=1&engine=${encodeURIComponent(line[1]!)}`, hash: `#${line[2]}` });
        } catch {
            return null;
        }
    }
    if (/^https?:\/\//.test(said)) {
        try {
            const link = new URL(said);
            return readCoreTarget({ search: link.search, hash: link.hash });
        } catch {
            return null;
        }
    }
    return /^[A-Za-z0-9]+$/.test(said) ? { word: said } : null;
}

/**
 * A toast for a notice, or null for one that goes to the log only (a print).
 * `called` is what a node's card is called: a person never sees its name in the patch.
 */
export function noticeToast(notice: CoreNotice, called: (node: string) => string | undefined = () => undefined): { kind: 'error' | 'warning'; id: string; title: string; description: string } | null {
    const where = notice.node ? ` (${called(notice.node) ?? notice.node})` : '';
    const text = capital(notice.text.replace(/\bnode '([^']+)'/g, (said, node: string) => called(node) ?? said));
    switch (notice.level) {
        case 'refused':
            // One slot per reason: the same refusal again does not stack.
            return { kind: 'error', id: `core-refused:${notice.text}`, title: `The engine refused that edit${where}`, description: text };
        case 'conflict':
            // This page held its own undo back: nothing was asked of the engine.
            return { kind: 'warning', id: `core-conflict:${notice.text}`, title: `Changed elsewhere since${where}`, description: text };
        case 'failed':
            return { kind: 'warning', id: `core-failed:${notice.node ?? notice.text}`, title: `A node is failing${where}`, description: text };
        case 'problem':
            return { kind: 'warning', id: `core-problem:${notice.text}`, title: 'The engine says', description: text };
        // A stopped plugin has its card on the Bench and on its node, with Restart.
        case 'stopped':
        case 'print':
        case 'note':
            return null;
    }
}
