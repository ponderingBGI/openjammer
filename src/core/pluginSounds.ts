/**
 * The sounds plugins say they have, found by what they are called and what
 * they are ("warm pad"), with no need to know which plugin has them. Picking
 * one puts its plugin on the canvas with that sound in it; said over a card of
 * that plugin it goes into that card, so that one after another is tried on
 * the same keys.
 *
 * The engine lists and loads them (`core/docs/plugins.md`, "Sounds").
 */

import { create } from 'zustand';
import type { ActionCtx } from '../store/commandRegistry';
import { useArrangementStore } from '../store/arrangementStore';
import { useGraphStore } from '../store/graphStore';
import { useHistoryStore } from '../store/historyStore';
import type { CoreGraphBinding } from './coreGraph';
import type { CoreSession, PluginSound } from './CoreSession';
import { inWebCore } from './coreSwitch';
import { playerOf } from './names';

/** One, with the words it is found by. */
interface Listed extends PluginSound {
    named: readonly string[];
    about: readonly string[];
}

export const usePluginSounds = create<{ sounds: readonly Listed[] }>(() => ({ sounds: [] }));

const split = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** Follow a session's plugin sounds. Returns the function that stops. */
export function attachPluginSounds(session: CoreSession): () => void {
    let asked = 0;
    const read = async () => {
        const mine = ++asked;
        const sounds = await session.pluginSounds();
        if (mine === asked) usePluginSounds.setState({ sounds: sounds.map((sound) => ({ ...sound, named: split(sound.name), about: split(sound.words) })) });
    };
    // A page hosts no plugins.
    if (inWebCore()) return () => {};
    const offs = [session.on('soundsRead', () => void read()), session.on('status', (status) => { if (status === 'live') void read(); })];
    if (session.status === 'live') void read();
    return () => {
        asked = -1;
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
            whole &&= here !== 1 && here !== 2;
            fits += here;
        }
        if (fits && (whole || !only)) found.push({ sound, whole, fits: fits + worth(sound) - sound.name.length / 1000 });
    }
    return found.sort((a, b) => b.fits - a.fits).slice(0, most).map(({ sound, whole }) => ({ sound, whole }));
}

/** How long a plugin may take to load a sound, in milliseconds: a large one still opens. */
const PATIENCE = 20_000;
/** What it holds then is said within this time of its last change, unless that is nothing new. */
const SETTLES = 4000;

/** The nodes that load a sound, each with what ends the wait. */
const loading = new Map<string, () => void>();
/** Whether what a node's plugin says now is of the sound it loads. */
export const loadsSound = (node: string): boolean => loading.has(node);

/** Load a sound into a node, and keep Ctrl+Z whole: with `label` it is a step of its own, else part of what added the node. */
async function load({ session, changedByPlugin, rename }: CoreGraphBinding, node: string, { name, file, key }: PluginSound, label?: string): Promise<void> {
    loading.get(node)?.();
    const was = new Map(session.patch.nodes.get(node)?.sets);
    /** What takes back each input that changed. */
    const undo = new Map<string, string>();
    let end = () => {};
    /** Resolves to whether the plugin took it. */
    let took = (_yes: boolean) => {};
    const taken = new Promise<boolean>((resolve) => { took = resolve; });
    const settled = new Promise<void>((done) => {
        let wait = setTimeout(() => end(), PATIENCE);
        let sounded = false;
        const still = () => {
            if (!sounded) return;
            clearTimeout(wait);
            wait = setTimeout(done, SETTLES);
        };
        const offs = [
            session.on('sounded', (which) => {
                if (which !== node) return;
                sounded = true;
                took(true);
                still();
            }),
            session.on('op', (op, line, own) => {
                if (own || (op.op !== 'set' && op.op !== 'unset') || !op.ref.startsWith(`${node}.`)) return;
                const port = op.ref.slice(node.length + 1);
                const before = was.get(port);
                const back = before === undefined ? `unset ${op.ref}` : `set ${op.ref} ${before}`;
                // What it held before is named first where nothing was, so that it can come back: no change of the sound's.
                const first = port === 'state' && before === undefined;
                if (label && !first) undo.set(op.ref, back);
                else {
                    changedByPlugin([line], [back]);
                    if (op.op === 'set') was.set(port, op.value);
                }
                if (label && !first && port === 'state') done();
                else still();
            }),
        ];
        end = () => {
            clearTimeout(wait);
            for (const off of offs) off();
            took(false);
            done();
        };
    });
    loading.set(node, end);
    if (!(await session.loadSound(node, file, key)).ok) end();
    // The card says what it plays, unless the person has a name for it.
    const card = useGraphStore.getState().nodes.get(node);
    const own = card?.named && !usePluginSounds.getState().sounds.some((sound) => sound.name === card.name);
    // So does the track that is called like the card.
    const track = card && label ? playerOf(card) : undefined;
    const named = (await taken) && !own ? await rename(node, name, false) : undefined;
    if (named?.ok && !label) changedByPlugin(named.lines, named.undo);
    await settled;
    end();
    if (loading.get(node) === end) loading.delete(node);
    const now = session.patch.nodes.get(node)?.sets;
    if (!label || !now || !(undo.size || named?.ok)) return;
    const lines = [...undo.keys()].map((ref) => {
        const value = now.get(ref.slice(node.length + 1));
        return value === undefined ? `unset ${ref}` : `set ${ref} ${value}`;
    });
    const history = useHistoryStore.getState();
    history.begin(label, 'graph');
    changedByPlugin([...lines, ...(named?.ok ? named.lines : [])], [...undo.values(), ...(named?.ok ? named.undo : [])], label);
    if (named?.ok && track) useArrangementStore.getState().apply({ kind: 'setTrackName', trackId: track.id, name });
    history.commit();
}

/** Play a sound: in the card of its plugin that was pointed at, else in a new one. */
export async function playSound(binding: CoreGraphBinding, sound: PluginSound, ctx?: ActionCtx): Promise<void> {
    const { session } = binding;
    const card = ctx?.node?.id;
    if (card !== undefined && session.patch.nodes.get(card)?.kind === sound.kind) return load(binding, card, sound, sound.name);
    const node = await binding.addWanted(sound.kind, ctx);
    if (node) await load(binding, node, sound);
}
