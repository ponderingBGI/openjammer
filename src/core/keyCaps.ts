/**
 * What is printed on the keys of the computer. Notes are played by where a key
 * lies (`event.code`), and what its cap says depends on the keyboard: the key
 * at `KeyZ` is a Y on a German or Swiss one, and a W on a French one. The
 * browser tells the whole layout where it can (Chromium); elsewhere each key
 * tells its own the first time it is pressed.
 */

import { create } from 'zustand';

type Caps = Readonly<Record<string, string>>;

/** The caps that differ from a US keyboard's, by physical key. */
export const useKeyCaps = create<{ caps: Caps }>(() => ({ caps: {} }));

const US: Caps = { Comma: ',', Period: '.', Semicolon: ';', Slash: '/', BracketLeft: '[', BracketRight: ']' };
const usCap = (code: string) => US[code] ?? code.replace(/^Key|^Digit/, '');

/** What the cap of a physical key says. */
export const capOf = (code: string, caps: Caps = useKeyCaps.getState().caps): string => caps[code] ?? usCap(code);

/** Only keys that write something, and no digits: those are printed on every layout, whatever they write unshifted. */
const LETTER = /^(Key[A-Z]|Comma|Period|Semicolon|Slash|Bracket(Left|Right))$/;

/** Take what a physical key writes. */
function take(caps: Caps, code: string, written: string): Caps {
    const cap = written.toUpperCase();
    // A dead key ("Dead") or a ligature is no cap.
    if (!LETTER.test(code) || [...cap].length !== 1 || !cap.trim() || capOf(code, caps) === cap) return caps;
    const next: Record<string, string> = { ...caps, [code]: cap };
    // Letters change places in pairs: the key that said this one until now says the other.
    const other = `Key${cap}`;
    if (LETTER.test(other) && other !== code && caps[other] === undefined) next[other] = capOf(code, caps);
    return next;
}

function put(caps: Caps): void {
    if (caps !== useKeyCaps.getState().caps) useKeyCaps.setState({ caps });
}

/** A key was pressed: its cap is what it wrote. */
export function learnCap(event: Pick<KeyboardEvent, 'code' | 'key' | 'shiftKey' | 'altKey' | 'ctrlKey' | 'metaKey'>): void {
    if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
    put(take(useKeyCaps.getState().caps, event.code, event.key));
}

/** Ask the browser for the whole layout, where it has one to tell. */
export async function readCaps(): Promise<void> {
    const keyboard = (navigator as { keyboard?: { getLayoutMap?(): Promise<Iterable<[string, string]>> } }).keyboard;
    try {
        const layout = await keyboard?.getLayoutMap?.();
        if (!layout) return;
        const caps: Record<string, string> = {};
        for (const [code, written] of layout) {
            const cap = written.toUpperCase();
            if (LETTER.test(code) && [...cap].length === 1 && cap.trim() && cap !== usCap(code)) caps[code] = cap;
        }
        put(caps);
    } catch {
        // Refused, as in a frame that may not ask: the keys tell their own.
    }
}
