/**
 * What the screen says about the core: the connection's state as a banner, and
 * each notice (a refused edit, a failing node, a problem) as a toast. Pure, so
 * the wording and the rules are tested without a browser.
 */

import type { CoreStatus } from './CoreSession';
import type { CoreNotice } from './coreGraph';
import { readCoreTarget } from './coreSwitch';

/** The banner for a state that is not "talking to the engine". */
export interface CoreStatusView {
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

/** The banner for a status, or null when nothing needs saying. */
export function statusView(status: CoreStatus, detail?: string): CoreStatusView | null {
    switch (status) {
        case 'live':
        case 'idle':
            return null;
        case 'connecting':
            return { tone: 'info', title: 'Connecting to the engine', message: 'The patch shows once the engine answers.', askForDoor: false };
        case 'retrying':
            return {
                tone: 'warning',
                title: 'Reconnecting to the engine',
                message: `${detail ? `${capital(detail)}. ` : ''}Trying again; edits made until it answers are not kept. If the engine was started again elsewhere, paste its new door.`,
                askForDoor: true,
            };
        case 'refused':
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

/** A toast for a notice, or null for one that goes to the log only (a print). */
export function noticeToast(notice: CoreNotice): { kind: 'error' | 'warning'; id: string; title: string; description: string } | null {
    const where = notice.node ? ` (${notice.node})` : '';
    switch (notice.level) {
        case 'refused':
            // One slot per reason: the same refusal again does not stack.
            return { kind: 'error', id: `core-refused:${notice.text}`, title: `The engine refused that edit${where}`, description: capital(notice.text) };
        case 'failed':
            return { kind: 'warning', id: `core-failed:${notice.node ?? notice.text}`, title: `A node is failing${where}`, description: capital(notice.text) };
        case 'problem':
            return { kind: 'warning', id: `core-problem:${notice.text}`, title: 'The engine says', description: capital(notice.text) };
        case 'stopped':
            return { kind: 'warning', id: `core-stopped:${notice.node ?? notice.text}`, title: `A plugin stopped${where}`, description: `${capital(notice.text)}. Restart it from its node.` };
        case 'print':
        case 'note':
            return null;
    }
}
