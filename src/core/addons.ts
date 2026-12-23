/**
 * Add-ons, as the page uses them: which there are, which are on, and which one
 * opens a file. The engine holds the list and the state (`core/README.md`,
 * "Add-ons"); this follows it and asks it for changes, as any client does.
 *
 * Imports no session at run time (types only), so the always-loaded app can
 * ask `isAddonOn` without the core's chunk.
 */

import { create } from 'zustand';
import type { CoreAnswer, CoreSession } from './CoreSession';
import { useCoreRuntime } from './coreRuntime';
import type { Addon } from './protocol';

export interface AddonsState {
    addons: readonly Addon[];
    /** Add what a file needs without asking. */
    always: boolean;
}

export const useAddons = create<AddonsState>(() => ({ addons: [], always: false }));

/** Where a page keeps which add-ons were out, for the moment before the engine lists them. */
const OUT = 'openjammer.addons.out';

function wasOut(id: string): boolean {
    try {
        return (localStorage.getItem(OUT) ?? '').split(' ').includes(id);
    } catch {
        return false;
    }
}

/** Whether an add-on is on. One the engine has not listed yet is as it was last, so nothing blinks in or out while a page starts. */
export function isAddonOn(id: string, addons = useAddons.getState().addons): boolean {
    return addons.find((addon) => addon.id === id)?.on ?? !wasOut(id);
}

/** {@link isAddonOn}, for a component. */
export const useAddonOn = (id: string): boolean => useAddons((state) => isAddonOn(id, state.addons));

/** Follow a session's add-ons. Returns the function that stops. */
export function attachAddons(session: CoreSession): () => void {
    let asked = 0;
    const read = async () => {
        const mine = ++asked;
        // Not answered: the engine is gone, and is read again once it is back.
        const said = await session.addons().catch(() => null);
        if (!said || mine !== asked) return;
        useAddons.setState(said);
        try {
            localStorage.setItem(OUT, said.addons.filter((addon) => !addon.on).map((addon) => addon.id).join(' '));
        } catch {
            // Not kept: the next page starts as if they were on.
        }
    };
    const offs = [session.on('loaded', () => void read()), session.on('addonsChanged', () => void read())];
    if (session.status === 'live') void read();
    return () => {
        asked = -1;
        for (const off of offs) off();
        useAddons.setState({ addons: [], always: false });
    };
}

const REFUSED: CoreAnswer = { ok: false, lines: [], reasons: ['the engine is not here'] };

const ask = (line: string): Promise<CoreAnswer> => useCoreRuntime.getState().binding?.session.request(line) ?? Promise.resolve(REFUSED);

export const addAddon = (id: string) => ask(`addon add ${id}`);
export const removeAddon = (id: string) => ask(`addon remove ${id}`);
export const setAlways = (on: boolean) => ask(`addon always ${on ? 'on' : 'off'}`);

/** Whether some text is a ComfyUI workflow, saved for its API or the ordinary way. */
function isComfyWorkflow(text: string): boolean {
    try {
        const said = JSON.parse(text) as Record<string, unknown> | null;
        if (!said || typeof said !== 'object') return false;
        if (Array.isArray(said.nodes) && Array.isArray(said.links)) return true;
        return Object.values(said).some((node) => typeof (node as { class_type?: unknown } | null)?.class_type === 'string');
    } catch {
        return false;
    }
}

/** The largest file whose text is read to tell what it is. */
const LOOK_INTO_MAX = 4 << 20;

/** Whether a PNG file says before its pixels which ComfyUI workflow made it. Only the start of each chunk is read. */
async function isComfyPicture(file: File): Promise<boolean> {
    // After the file's mark, each chunk is its length, its name, its body and a sum.
    for (let at = 8; at < file.size;) {
        const head = await file.slice(at, at + 17).arrayBuffer();
        if (head.byteLength < 12) return false;
        const text = new TextDecoder('latin1').decode(head).slice(4);
        if (/^(tEXt|iTXt)(workflow|prompt\0)/.test(text)) return true;
        if (/^(IDAT|IEND)/.test(text)) return false;
        at += 12 + new DataView(head).getUint32(0);
    }
    return false;
}

/** The `like=` of a picture ComfyUI made: a picture still, wherever the workflow in it is of no use. */
export const COMFY_PICTURE = 'comfyui-picture';

/** What each `like=` of an add-on's `opens` line looks for in a file. */
const LIKE: Readonly<Record<string, (file: File) => Promise<boolean>>> = {
    'comfyui-workflow': async (file) => file.size <= LOOK_INTO_MAX && isComfyWorkflow(await file.text()),
    [COMFY_PICTURE]: isComfyPicture,
};

export interface Opener {
    addon: Addon;
    opens: Addon['opens'][number];
}

/** The add-on that opens a file, by its ending and, where an ending says too little, by what is in it. What is in it says more than its ending, so that is asked first. One that cannot be read has none. With `plain`, a picture is a picture, whatever made it. */
export async function openerOf(file: File, addons = useAddons.getState().addons, plain = false): Promise<Opener | null> {
    const name = file.name.toLowerCase();
    let byEnding: Opener | null = null;
    for (const addon of addons) {
        for (const opens of addon.opens) {
            if (!name.endsWith(opens.ending)) continue;
            if (!opens.like) {
                byEnding ??= { addon, opens };
                continue;
            }
            // Nobody is asked to add ComfyUI for a picture.
            if (opens.like === COMFY_PICTURE && (plain || !addon.on)) continue;
            if (await LIKE[opens.like]?.(file).catch(() => false)) return { addon, opens };
        }
    }
    return byEnding;
}
