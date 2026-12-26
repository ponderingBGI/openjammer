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
import { placeOf } from './families';
import { isInstrument } from './keyboardInHand';
import { readyOf, wordsForKind, type Ready } from './kindWords';
import { kindTitle } from './projection';
import type { Kind, KindPlugin } from './protocol';
import { OLDER_KINDS, recordedOf } from './recorded';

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
    light: 'Light',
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

/** The timeline makes its own tracks: one alone would play nothing. */
const TRACK = 'timeline.track';

/** The two wheels of a keyboard as one: it is inside the instruments, and does nothing to a sound. */
const WHEELS = 'ctl.vibrato';

/** Whether a kind can go on a sound wire: it takes a sound in and gives one out, and is no instrument. */
export const goesOnAWire = (kind: Kind): boolean => !kind.plugin?.instrument && [kind.in, kind.out].every((ports) => ports.some((port) => port.flow === 'stream'));

/** A blueprint that comes with ComfyUI: found by its name, so that the word "comfy" finds what the person made. */
const shipped = (kind: Kind) => Boolean(kind.comfyui && !kind.comfyui.file);

/**
 * One "Add <kind>" action per kind, grouped by prefix and sorted within a group
 * by name. `add` runs with the surface's context (the clicked canvas point).
 * One that another replaced is not offered, nor a plugin that is not here: a
 * song knows it still, and another card of it would be silent too.
 * A kind of an add-on that is not on (`on`) is found by searching and is in no
 * menu: choosing it adds it. So are the parts every patch is made of, which
 * come with the app: few people look for a gain. `known` has more words for a
 * plugin than it says itself. A kind that comes ready set too (`Card.ready`) has
 * an action for each, which is only found by its name.
 */
export function kindActions(kinds: Iterable<Kind>, add: (kind: string, ctx?: ActionCtx, ready?: Ready) => void, on: (kind: Kind) => boolean = () => true, known: (plugin: KindPlugin) => Pick<Action, 'keywords' | 'goodFor'> | undefined = () => undefined): Action[] {
    // Two cables in one socket add up by themselves: what does it is no card to pick.
    const sorted = [...kinds].filter(({ id, plugin }) => plugin?.installed !== false && id !== TRACK && id !== WHEELS && !JOINT_KINDS.has(id) && !REPLACED_KINDS.has(id) && !OLDER_KINDS.has(id)).sort((a, b) => rank(a.id) - rank(b.id) || kindGroup(a.id).localeCompare(kindGroup(b.id)) || kindTitle(a).localeCompare(kindTitle(b)));
    const plain = sorted.map((kind): Action => {
        const group = kindGroup(kind.id);
        // Every instrument has the same inputs: their names find what is made for them.
        const more = kind.plugin && known(kind.plugin);
        const ports = recordedOf(kind.id) ? [] : [...kind.in, ...kind.out].map((port) => port.name);
        return {
            id: kindActionId(kind.id),
            kind: kind.id,
            place: placeOf(kind),
            title: `Add ${kindTitle(kind)}`,
            group,
            keywords: [...(shipped(kind) ? [] : [kind.id, kindPrefix(kind.id)]), ...(kind.plugin ? [kind.plugin.name, kind.plugin.vendor, 'plugin', ...(kind.plugin.features ?? []), ...(more?.keywords ?? [])] : []), ...(kind.comfyui && !shipped(kind) ? ['comfyui', 'workflow'] : []), ...ports, 'add', 'node', 'create'],
            aka: wordsForKind(kind.id),
            goodFor: more?.goodFor,
            plays: isInstrument(kind),
            targets: ['global', 'canvasPoint', 'selection'],
            surfaces: on(kind) && kind.addon !== 'core' ? ['palette', 'menu'] : ['palette'],
            run: (ctx) => add(kind.id, ctx),
        };
    });
    const ready = sorted.flatMap((kind, at) => readyOf(kind.id).map((one): Action => ({
        ...plain[at]!, id: `${kindActionId(kind.id)}.${one.name}`, title: `Add ${one.name}`, from: kindTitle(kind), keywords: [], aka: one.words, surfaces: ['palette'], run: (ctx) => add(kind.id, ctx, one),
    })));
    return [...plain, ...ready];
}
