/**
 * The sounds plugins say they have, found by what they are called and what
 * they are ("warm pad"), with no need to know which plugin has them. Picking
 * one puts its plugin on the canvas with that sound in it; said over a card of
 * that plugin it goes into that card, so that one after another is tried on
 * the same keys.
 *
 * The engine lists and loads them (`core/docs/plugins.md`, "Sounds").
 */

import { toast } from 'sonner';
import { create } from 'zustand';
import type { ActionCtx } from '../store/commandRegistry';
import type { CoreGraphBinding } from './coreGraph';
import type { CoreSession, PluginSound } from './CoreSession';
import { writtenAt } from './coreGroups';
import { inWebCore } from './coreSwitch';

/** One, with the words it is found by. */
interface Listed extends PluginSound {
    named: readonly string[];
    about: readonly string[];
}

export const usePluginSounds = create<{ sounds: readonly Listed[] }>(() => ({ sounds: [] }));

const split = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** Follow a session's plugin sounds. Returns the function that stops. */
export function attachPluginSounds(session: CoreSession): () => void {
    let reads = 0;
    const read = async () => {
        const mine = ++reads;
        const sounds = await session.pluginSounds();
        if (mine === reads) usePluginSounds.setState({ sounds: sounds.map((sound) => ({ ...sound, named: split(sound.name), about: split(sound.words) })) });
    };
    // A page hosts no plugins.
    if (inWebCore()) return () => {};
    const offs = [session.on('soundsRead', () => void read()), session.on('status', (status) => { if (status === 'live') void read(); })];
    if (session.status === 'live') void read();
    return () => {
        reads = -1;
        asked.clear();
        for (const off of offs) off();
        usePluginSounds.setState({ sounds: [] });
    };
}

/** "A warm pad sound": the words that say nothing of which. */
const NOTHING = new Set(['a', 'an', 'the', 'some', 'sound', 'sounds', 'preset', 'patch', 'please']);
/** Fewer letters begin too many names. */
const SAID_FROM = 3;

export interface SoundSaid {
    sound: PluginSound;
    /** Every word is one of its own, not only the beginning of one. */
    whole: boolean;
}

interface Wanted {
    /** At most so many. */
    most: number;
    /** Only those with whole words that are said. */
    whole: boolean;
    /** What the plugin with this kind is called; none when it is not here. */
    titleOf: (kind: string) => string | undefined;
    /** How much the person takes to it, under 1. */
    worth?: (sound: PluginSound) => number;
}

/** The sounds that have every word that is said, those that are called so before those that are such. */
export function soundsSaid(said: string, { most, whole: only, titleOf, worth = () => 0 }: Wanted): SoundSaid[] {
    const words = split(said).filter((word) => !NOTHING.has(word));
    if (words.join('').length < SAID_FROM) return [];
    const found: Array<SoundSaid & { fits: number }> = [];
    const titles = new Map<string, readonly string[] | undefined>();
    for (const sound of usePluginSounds.getState().sounds) {
        if (!titles.has(sound.kind)) {
            const title = titleOf(sound.kind);
            titles.set(sound.kind, title === undefined ? undefined : split(title));
        }
        const of = titles.get(sound.kind);
        if (!of) continue;
        let fits = 0;
        let whole = true;
        for (const word of words) {
            // "pad" is one of the "Pads", "bass" one of the "Basses".
            const is = (own: string) => own === word || own === `${word}s` || own === `${word}es`;
            const begins = (own: string) => own.startsWith(word);
            const here = sound.named.some(is) ? 4 : sound.about.some(is) ? 3 : sound.named.some(begins) ? 2 : sound.about.some(begins) ? 1 : 0;
            // "surge bass" is a bass of Surge XT, "surge" alone none of its sounds.
            if (!here && !of.some(begins)) {
                fits = 0;
                break;
            }
            whole &&= here ? here > 2 : of.some(is);
            fits += here;
        }
        if (fits && (whole || !only)) found.push({ sound, whole, fits: fits + worth(sound) - sound.name.length / 1000 });
    }
    return found.sort((a, b) => b.fits - a.fits).slice(0, most).map(({ sound, whole }) => ({ sound, whole }));
}

/** A sound that a node's plugin was told to load. */
export interface AskedSound {
    sound: Pick<PluginSound, 'name' | 'file' | 'key'>;
    /** Its node was put there for it: it is part of what added that. */
    adds: boolean;
}

/** Those that plugins have not taken yet, by node, in the order they were asked for. */
const asked = new Map<string, AskedSound[]>();

/** A node's plugin took a sound (`sounded`): the one that was asked for here, if it was. */
export function takeAsked(node: string, file: string, key: string): AskedSound | undefined {
    const waiting = asked.get(node) ?? [];
    const at = waiting.findIndex(({ sound }) => sound.file === file && sound.key === key);
    if (at < 0) return undefined;
    // They are answered in turn: those before it could not be loaded, or gave way to it.
    asked.set(node, waiting.slice(at + 1));
    return waiting[at];
}

/**
 * The sound of the same plugin that comes `by` after the one a node was given last, else after the
 * one its card is called by; round again at the end. `alike` stays among those that are such: its other basses.
 */
export function soundAfter(node: string, kind: string, name: string | undefined, by: 1 | -1, alike = false): PluginSound | undefined {
    const all = usePluginSounds.getState().sounds.filter((sound) => sound.kind === kind);
    const waits = asked.get(node)?.at(-1)?.sound;
    const now = waits ? all.find(({ file, key }) => file === waits.file && key === waits.key) : all.find((sound) => sound.name === name);
    const family = alike && now ? all.filter(({ words }) => words === now.words) : all;
    const at = now ? family.indexOf(now) + by : by > 0 ? 0 : -1;
    const next = family.at(at % (family.length || 1));
    return next === now ? undefined : next;
}

/** Have a node's plugin load a sound. What takes it back, and its name on the card, come once it has it (`pluginEdits.ts`). */
async function load({ session }: CoreGraphBinding, node: string, sound: PluginSound, adds: boolean): Promise<void> {
    const one: AskedSound = { sound, adds };
    asked.set(node, [...(asked.get(node) ?? []), one]);
    const answer = await session.loadSound(node, sound.file, sound.key);
    if (answer.ok) return;
    asked.set(node, (asked.get(node) ?? []).filter((other) => other !== one));
    if (!answer.gone) toast.error(answer.reasons.join('; ') || `${sound.name} was not loaded`, { id: `core-sound:${node}` });
}

/** Play a sound: in the card of its plugin that was pointed at, else in a new one. */
export async function playSound(binding: CoreGraphBinding, sound: PluginSound, ctx?: ActionCtx): Promise<void> {
    const { session } = binding;
    const card = ctx?.node?.id;
    const at = card === undefined ? null : writtenAt(session, card);
    if (card !== undefined && at?.doc.nodes.get(at.local)?.kind === sound.kind) return load(binding, card, sound, false);
    const node = await binding.addWanted(sound.kind, ctx);
    if (node) await load(binding, node, sound, true);
}
