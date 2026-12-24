/**
 * What a person put on the pads of a song goes along to the next song of the
 * set: a pad that plays, records or goes on does so in all of them. Each
 * project keeps what its pads press (`midi/does.ts`), so it is written into the
 * next one, where neither the button nor the pad has another use.
 *
 * The page is loaded anew for each project, so it is handed over in the
 * session's storage, which ends with the window.
 */

import { readMap } from '../midi/controls';
import { sameSource } from '../midi/devices';
import { deviceKey, faceFor, useDevices } from '../midi/deviceStore';
import { readDoes, writeDoes, type Does } from '../midi/does';
import { midiNodes, textOf } from './deviceEdits';
import type { CoreSession } from './CoreSession';
import type { CoreModel } from './projection';

const KEPT = 'openjammer.pads-along';

const kept = () => JSON.parse(sessionStorage.getItem(KEPT) ?? '{}') as Record<string, unknown>;

/** Hand on what the pads press here, or nothing: a project from outside the set has its own. What the song before put on a pad goes on through this one, also where it has no card of the device, or the pad turns something here. */
export function takePadsAlong(session: Pick<CoreSession, 'patch' | 'insides'>, along: boolean): void {
    const { library } = useDevices.getState();
    try {
        const here: Record<string, string> = {};
        // Joined here as well: the card may have come in this moment, with nothing on it yet.
        if (along) for (const { name, does } of midiNodes(session)) if (name && does) here[deviceKey(library, name)] ??= writeDoes(withPadsBefore(readDoes(does), padsBefore(name), ownOf(name), () => false));
        sessionStorage.setItem(KEPT, JSON.stringify(along ? { ...kept(), ...here } : {}));
    } catch {
        // No storage: the next song has the pads it was made with.
    }
}

/** What a device presses as it comes, which nobody chose. */
const ownOf = (name: string): Does => readDoes(faceFor(useDevices.getState(), name)?.does ?? '');

/** What the pads of a device pressed in the song before. */
export function padsBefore(name: string): Does {
    try {
        const does = kept()[deviceKey(useDevices.getState().library, name)];
        return readDoes(typeof does === 'string' ? does : '');
    } catch {
        return new Map();
    }
}

/** A hand changed what the pads of a device press here: the song before has no more say, also when the page is loaded again. */
export function forgetPadsBefore(name: string): void {
    try {
        const { [deviceKey(useDevices.getState().library, name)]: _, ...by } = kept();
        sessionStorage.setItem(KEPT, JSON.stringify(by));
    } catch {
        // No storage: nothing was handed over.
    }
}

/**
 * What the pads of a device press with those of the song before. `own` is what
 * the device presses as it comes, which nobody chose; `busy` whether a pad
 * turns something here. What is about a part of one song (`section.chorus`)
 * stays there.
 */
export function withPadsBefore(does: Does, before: Does, own: Does, busy: (source: string) => boolean): Map<string, string> {
    const chosen = (word: string, source: string) => own.get(word) !== source;
    const next = new Map(does);
    for (const [word, source] of before) {
        const has = next.get(word);
        if (word.includes('.') || !chosen(word, source) || (has !== undefined && chosen(word, has)) || busy(source)) continue;
        const other = [...next].find(([to, by]) => to !== word && sameSource(by, source));
        if (other && chosen(...other)) continue;
        if (other) next.delete(other[0]);
        next.set(word, source);
    }
    return next;
}

/** What the device `local` should say that its pads press, or null where it says so already: what it presses as it comes, and with `before` what the song before put on them. */
export function doesHere(model: Pick<CoreModel, 'patch'>, local: string, before: boolean): string | null {
    const name = textOf(model, local, 'name');
    const written = model.patch.nodes.get(local)?.sets.has('does') ? textOf(model, local, 'does') : null;
    const own = ownOf(name);
    const wired = new Set(model.patch.wires.values());
    const busy = [...readMap(textOf(model, local, 'map'))].filter(([output]) => wired.has(`${local}.${output}`)).map(([, { source }]) => source);
    const does = written === null ? own : readDoes(written);
    const says = writeDoes(before ? withPadsBefore(does, padsBefore(name), own, (source) => busy.some((other) => sameSource(other, source))) : does);
    return says === (written === null ? '' : writeDoes(does)) ? null : says;
}
