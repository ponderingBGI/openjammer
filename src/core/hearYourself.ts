/**
 * Hearing what one sings or plays into the computer while one does. A
 * microphone is added loose, for in a room with its speakers it would howl;
 * whoever wears headphones, or plays a guitar, asks for it by name.
 */

import type { CoreGraphBinding } from './coreGraph';
import { AUDIO_IN_KIND } from './nodeKeys';
import { isSound, kindOf, wiresOut } from './passes';
import { cabled, speakerIn } from './playsAtOnce';
import { freeId, type CoreModel } from './projection';

const LOOPER = 'audio.looper';

/** A device that takes in the room, or may, by the names computers give theirs: not one a guitar is plugged into. */
export const takesInTheRoom = (device: string): boolean => /\bmic|mikrofon|array|webcam|camera|internal|built-?in|headset|airpods|hands-?free|default|\bhd|\balc|realtek|pipewire|pulse/i.test(device);

/** Whether a node lets through what it takes in: a muted input does not, nor a looper that gives only its loop, nor the track of a voice that is not heard live. */
function holdsBack({ patch }: CoreModel, node: string): string | null {
    const is = (port: string, value: number) => !patch.wires.has(`${node}.${port}`) && Number(patch.nodes.get(node)?.sets.get(port)) === value;
    switch (patch.nodes.get(node)?.kind) {
        case AUDIO_IN_KIND: return is('mute', 1) ? `set ${node}.mute 0` : null;
        case LOOPER: return is('dry', 0) ? `set ${node}.dry 1` : null;
        case 'timeline.track': return is('monitor', 0) ? `set ${node}.monitor 1` : null;
        default: return null;
    }
}

/** The lines by which the sound input `input` is heard live, through all that is behind it. None when it is heard already. */
function linesFor(model: CoreModel, input: string): string[] {
    const out = wiresOut(model.patch);
    const lines: string[] = [];
    const ends: string[] = [];
    let heard = false;
    const seen = new Set([input]);
    // A set goes on over what is added to it meanwhile.
    for (const node of seen) {
        const opens = holdsBack(model, node);
        if (opens) lines.push(opens);
        const next = out(node).flatMap(([, target, port]) => (kindOf(model, target)?.in.some((one) => one.name === port && isSound(one)) ? [target] : []));
        const on = next.filter((target) => model.patch.nodes.get(target)?.kind === 'audio.out' || kindOf(model, target)?.out.some(isSound));
        if (!on.length) ends.push(node);
        for (const target of on) {
            if (model.patch.nodes.get(target)?.kind === 'audio.out') heard = true;
            else seen.add(target);
        }
    }
    if (heard) return lines;
    const speaker = speakerIn(model);
    return speaker ? [...lines, ...ends.map((node) => `wire ${node}.${kindOf(model, node)!.out.find(isSound)!.name} -> ${speaker}`)] : [];
}

/** The lines by which one hears oneself: by the input that is chosen, else by every one there is. Null where there is none, or it is heard already. */
export function hearLines(model: CoreModel, claimed: ReadonlySet<string>, chosen?: string): string[] | null {
    const inputs = [...model.patch.nodes].filter(([, { kind }]) => kind === AUDIO_IN_KIND).map(([node]) => node);
    const lines = (chosen !== undefined && inputs.includes(chosen) ? [chosen] : inputs).flatMap((input) => linesFor(model, input));
    return lines.length ? cabled(model, claimed, [...new Set(lines)]) : null;
}

/** The lines that add the input a guitar is plugged into, heard where nothing can howl. Its id is its name on the canvas. */
export function guitarLines(model: CoreModel, claimed: ReadonlySet<string>, heard: boolean): string[] {
    const id = freeId(model, 'x.guitar', claimed);
    const speaker = heard ? speakerIn(model) : undefined;
    return [`node ${id} ${AUDIO_IN_KIND}`, ...(speaker ? [`wire ${id}.audio -> ${speaker}`] : [])];
}

/** Hear the input `chosen` live, or all there are, as one step of undo. */
export const hearYourself = (binding: Pick<CoreGraphBinding, 'applyEdit'>, chosen?: string) =>
    binding.applyEdit((model, claimed) => hearLines(model, claimed, chosen), 'Hear yourself');
