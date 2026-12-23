/**
 * Adding on the core: one action per kind the engine said it has, in the
 * registry the field on the canvas reads (`components/Ask/commands.ts`). It
 * offers them where a hand points and finds them by title, group and keywords,
 * so registering these is all it takes.
 *
 * Groups follow the kind id's prefix (`audio.filter` -> `audio`), each with a
 * word a person reads; a prefix this table does not know is shown title-cased,
 * so a new family of kinds appears without a change here.
 */

import type { Action, ActionCtx } from '../store/commandRegistry';
import { REPLACED_KINDS } from './corePictures';
import { JOINT_KINDS } from './joins';
import { wordsForKind } from './kindWords';
import { kindTitle } from './projection';
import type { Kind } from './protocol';
import { DRAWN_KINDS, recordedOf } from './recorded';

/** The group of each kind prefix, in the order they are offered. A plugin in two formats is two kinds: the group tells them apart. */
const KIND_GROUPS: Readonly<Record<string, string>> = {
    audio: 'Sound',
    instrument: 'Instruments',
    keys: 'Play',
    midi: 'Play',
    note: 'Notes',
    ctl: 'Control',
    text: 'Text',
    colour: 'Colour',
    picture: 'Picture',
    video: 'Video',
    comfy: 'ComfyUI',
    clap: 'CLAP',
    vst3: 'VST3',
    au: 'AU',
};

/** The id prefix of a kind: `audio.filter` -> `audio`. */
function kindPrefix(kind: string): string {
    const dot = kind.indexOf('.');
    return dot > 0 ? kind.slice(0, dot) : kind;
}

/** The group a kind is in. */
export function kindGroup(kind: string): string {
    const prefix = kindPrefix(kind);
    return KIND_GROUPS[prefix] ?? prefix.charAt(0).toUpperCase() + prefix.slice(1);
}

/** The action id that adds a kind. */
export const kindActionId = (kind: string) => `node.add.core.${kind}`;

const order = [...new Set(Object.values(KIND_GROUPS))];
const rank = (kind: string) => {
    const at = order.indexOf(kindGroup(kind));
    return at < 0 ? order.length : at;
};

/**
 * What music begins with, in the order it is offered: also from an add-on that
 * is not on yet, which comes along when it is chosen.
 */
export const BEGIN_WITH: readonly string[] = [
    'instrument.piano', 'instrument.drums', 'audio.poly', 'instrument.bass', 'instrument.guitar', 'audio.in', 'audio.sampler', 'audio.looper',
    'note.steps', 'audio.reverb', 'audio.delay', 'keys.in', 'audio.out',
].map(kindActionId);

/** Found by name, and not offered before a word is typed: tools of who builds nodes, and what the app puts in by itself. */
const BY_NAME_ONLY: ReadonlySet<string> = new Set(['ctl.print', 'ctl.probe', 'audio.mono', 'audio.widen', 'timeline.track']);

/** Whether a kind can go on a sound wire: it takes a sound in and gives one out, and is no instrument. */
export const goesOnAWire = (kind: Kind): boolean => !kind.plugin?.instrument && [kind.in, kind.out].every((ports) => ports.some((port) => port.flow === 'stream'));

/** A blueprint that comes with ComfyUI: found by its name, so that the word "comfy" finds what the person made. */
const shipped = (kind: Kind) => Boolean(kind.comfyui && !kind.comfyui.file);

/**
 * One "Add <kind>" action per kind, grouped by prefix and sorted within a group
 * by name. `add` runs with the surface's context (the clicked canvas point).
 * One that another replaced is not offered, a drawn instrument that is recorded now neither.
 * A kind of an add-on that is not on (`on`) is found by searching and is in no
 * menu, but for what music begins with: choosing it adds it.
 */
export function kindActions(kinds: Iterable<Kind>, add: (kind: string, ctx?: ActionCtx) => void, on: (kind: Kind) => boolean = () => true): Action[] {
    // Two cables in one socket add up by themselves: what does it is no card to pick.
    const sorted = [...kinds].filter(({ id }) => !JOINT_KINDS.has(id) && !REPLACED_KINDS.has(id) && !DRAWN_KINDS.has(id)).sort((a, b) => rank(a.id) - rank(b.id) || kindGroup(a.id).localeCompare(kindGroup(b.id)) || kindTitle(a).localeCompare(kindTitle(b)));
    return sorted.map((kind): Action => {
        const group = kindGroup(kind.id);
        // Every instrument has the same inputs: their names find what is made for them.
        const ports = recordedOf(kind.id) ? [] : [...kind.in, ...kind.out].map((port) => port.name);
        return {
            id: kindActionId(kind.id),
            title: `Add ${kindTitle(kind)}`,
            group,
            keywords: [...(shipped(kind) ? [] : [kind.id, kindPrefix(kind.id)]), ...(kind.plugin ? [kind.plugin.name, kind.plugin.vendor, 'plugin', ...(kind.plugin.features ?? [])] : []), ...(kind.comfyui && !shipped(kind) ? ['comfyui', 'workflow'] : []), ...ports, 'add', 'node', 'create'],
            aka: wordsForKind(kind.id),
            targets: ['global', 'canvasPoint', 'selection'],
            surfaces: !BY_NAME_ONLY.has(kind.id) && (on(kind) || BEGIN_WITH.includes(kindActionId(kind.id))) ? ['palette', 'menu'] : ['palette'],
            run: (ctx) => add(kind.id, ctx),
        };
    });
}
