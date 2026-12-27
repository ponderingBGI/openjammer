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

interface SoundIndex {
    byPrefix2: Map<string, Int32Array>;
    byKind: Map<string, Listed[]>;
}

const INDEX_MIN = 64;
const soundIndexes = new WeakMap<readonly Listed[], SoundIndex>();

function indexOfSounds(sounds: readonly Listed[]): SoundIndex {
    let index = soundIndexes.get(sounds);
    if (index) return index;
    const prefixLists = new Map<string, number[]>();
    const byKind = new Map<string, Listed[]>();
    for (let i = 0; i < sounds.length; i++) {
        const sound = sounds[i]!;
        let kindList = byKind.get(sound.kind);
        if (!kindList) {
            kindList = [];
            byKind.set(sound.kind, kindList);
        }
        kindList.push(sound);
        let seen0 = '';
        let seen1 = '';
        let seenMore: Set<string> | null = null;
        const addPrefix = (token: string) => {
            if (token.length < 2) return;
            const p = token.slice(0, 2);
            if (p === seen0 || p === seen1) return;
            if (!seen0) seen0 = p;
            else if (!seen1) seen1 = p;
            else {
                if (!seenMore) seenMore = new Set([seen0, seen1]);
                if (seenMore.has(p)) return;
                seenMore.add(p);
            }
            let list = prefixLists.get(p);
            if (!list) {
                list = [];
                prefixLists.set(p, list);
            }
            list.push(i);
        };
        for (let j = 0; j < sound.named.length; j++) addPrefix(sound.named[j]!);
        for (let j = 0; j < sound.about.length; j++) addPrefix(sound.about[j]!);
    }
    const byPrefix2 = new Map<string, Int32Array>();
    for (const [p, list] of prefixLists) byPrefix2.set(p, Int32Array.from(list));
    index = { byPrefix2, byKind };
    soundIndexes.set(sounds, index);
    return index;
}

function hasExactOrPlural(tokens: readonly string[], word: string, wordS: string, wordEs: string): boolean {
    for (let i = 0; i < tokens.length; i++) {
        const own = tokens[i]!;
        if (own === word || own === wordS || own === wordEs) return true;
    }
    return false;
}

function hasPrefix(tokens: readonly string[], word: string): boolean {
    for (let i = 0; i < tokens.length; i++) {
        if (tokens[i]!.startsWith(word)) return true;
    }
    return false;
}

/** Intersect two sorted ascending Int32Arrays into a new sorted Int32Array. */
function intersectSorted(a: Int32Array, b: Int32Array): Int32Array {
    const out: number[] = [];
    let ia = 0;
    let ib = 0;
    while (ia < a.length && ib < b.length) {
        const va = a[ia]!;
        const vb = b[ib]!;
        if (va === vb) {
            out.push(va);
            ia++;
            ib++;
        } else if (va < vb) {
            ia++;
        } else {
            ib++;
        }
    }
    return Int32Array.from(out);
}

/** The sounds that have every word that is said, those that are called so before those that are such. */
export function soundsSaid(said: string, { most, whole: only, titleOf, worth = () => 0 }: Wanted): SoundSaid[] {
    const words = split(said).filter((word) => !NOTHING.has(word));
    if (words.join('').length < SAID_FROM) return [];
    const sounds = usePluginSounds.getState().sounds;
    if (!sounds.length || most <= 0) return [];

    const terms = words.map((word) => ({ word, s: `${word}s`, es: `${word}es` }));
    const titles = new Map<string, readonly string[] | undefined>();
    const titleFor = (kind: string) => {
        if (!titles.has(kind)) {
            const title = titleOf(kind);
            titles.set(kind, title === undefined ? undefined : split(title));
        }
        return titles.get(kind);
    };

    let candidates: Int32Array | null = null;
    if (sounds.length >= INDEX_MIN) {
        const index = indexOfSounds(sounds);
        // Resolve titles once per unique kind so we know which query words cannot be satisfied by any plugin title.
        const kindTitles: Array<readonly string[]> = [];
        for (const kind of index.byKind.keys()) {
            const of = titleFor(kind);
            if (of) kindTitles.push(of);
        }
        if (!kindTitles.length) return [];

        const lists: Int32Array[] = [];
        for (let t = 0; t < terms.length; t++) {
            const { word } = terms[t]!;
            if (word.length < 2) continue;
            let matchesAnyTitle = false;
            for (let k = 0; k < kindTitles.length; k++) {
                if (hasPrefix(kindTitles[k]!, word)) {
                    matchesAnyTitle = true;
                    break;
                }
            }
            if (!matchesAnyTitle) {
                const list = index.byPrefix2.get(word.slice(0, 2));
                if (!list) return [];
                lists.push(list);
            }
        }
        if (lists.length === 1) {
            candidates = lists[0]!;
        } else if (lists.length > 1) {
            lists.sort((a, b) => a.length - b.length);
            let cur = lists[0]!;
            for (let i = 1; i < lists.length && cur.length > 0; i++) {
                cur = intersectSorted(cur, lists[i]!);
            }
            if (cur.length === 0) return [];
            candidates = cur;
        }
    }

    const found: Array<SoundSaid & { fits: number }> = [];
    const scoreAt = (sound: Listed) => {
        const of = titleFor(sound.kind);
        if (!of) return;
        let fits = 0;
        let whole = true;
        for (let t = 0; t < terms.length; t++) {
            const { word, s, es } = terms[t]!;
            // "pad" is one of the "Pads", "bass" one of the "Basses".
            const here = hasExactOrPlural(sound.named, word, s, es) ? 4
                : hasExactOrPlural(sound.about, word, s, es) ? 3
                    : hasPrefix(sound.named, word) ? 2
                        : hasPrefix(sound.about, word) ? 1 : 0;
            // "surge bass" is a bass of Surge XT, "surge" alone none of its sounds.
            if (!here && !hasPrefix(of, word)) {
                fits = 0;
                break;
            }
            whole &&= here ? here > 2 : hasExactOrPlural(of, word, s, es);
            fits += here;
        }
        if (fits && (whole || !only)) found.push({ sound, whole, fits: fits + worth(sound) - sound.name.length / 1000 });
    };

    if (candidates !== null) {
        for (let c = 0; c < candidates.length; c++) scoreAt(sounds[candidates[c]!]!);
    } else {
        for (let i = 0; i < sounds.length; i++) scoreAt(sounds[i]!);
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
    const sounds = usePluginSounds.getState().sounds;
    const all = sounds.length >= INDEX_MIN ? (indexOfSounds(sounds).byKind.get(kind) ?? []) : sounds.filter((sound) => sound.kind === kind);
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
