/**
 * What the assistant has learnt of the person. It belongs to Openjammer and
 * not to whoever does the thinking: Claude Code, Codex, a key of their own,
 * all of them are told it with every ask and all of them add to it, so it is
 * one assistant that stays when the model behind it changes.
 *
 * It is small on purpose. A note that finds no room is refused with all there
 * is, and the model makes room by saying two things in one: what is kept is
 * what still holds next month. (The idea is that of Hermes Agent,
 * https://github.com/NousResearch/hermes-agent.)
 *
 * In the desktop app it is a file the person can read and change by hand
 * (`src-tauri/src/assistant/mod.rs`); in a browser the page keeps it.
 */

import { create } from 'zustand';
import { tauriBridge } from '../core/desktopBridge';
import type { AskTool } from './ask/toolbox';

export type About = 'them' | 'work';

export interface Note {
    about: About;
    text: string;
}

/** How many letters there are for each. */
const ROOM: Readonly<Record<About, number>> = { them: 1_400, work: 2_200 };
const LONGEST = 240;
const KEPT = 'openjammer.memory';
const HEADS: Readonly<Record<About, string>> = { them: '## You', work: '## How you work here' };

export const useMemory = create<{ notes: readonly Note[] }>(() => ({ notes: [] }));

const parse = (text: string): Note[] => {
    let about: About = 'work';
    return text.split('\n').flatMap((line) => {
        if (line.startsWith('#')) about = line.trim() === HEADS.them ? 'them' : 'work';
        const note = /^\s*[-*] +(.+)$/.exec(line)?.[1]?.trim();
        return note ? [{ about, text: note }] : [];
    });
};

const print = (notes: readonly Note[]): string =>
    `# What your assistant knows\n\nChange or delete what you like: it is read again with every ask.\n${(['them', 'work'] as const)
        .map((about) => `\n${HEADS[about]}\n\n${notes.filter((note) => note.about === about).map(({ text }) => `- ${text}\n`).join('')}`)
        .join('')}`;

/** Read it again: it may have been changed by hand, or in another window. */
export async function recall(): Promise<readonly Note[]> {
    const bridge = tauriBridge();
    const text = await (bridge ? bridge.invoke<string>('assistant_memory') : localStorage.getItem(KEPT));
    const notes = parse(text ?? '');
    useMemory.setState({ notes });
    return notes;
}

async function keep(notes: readonly Note[]): Promise<void> {
    const bridge = tauriBridge();
    const text = print(notes);
    if (bridge) await bridge.invoke('assistant_memory_keep', { text });
    else localStorage.setItem(KEPT, text);
    useMemory.setState({ notes });
}

let changing: Promise<unknown> = Promise.resolve();
/** One change after the other: each reads what the one before has kept. */
function inTurn<T>(change: () => Promise<T>): Promise<T> {
    const mine = changing.then(change);
    changing = mine.catch(() => {});
    return mine;
}

export const forget = (gone: Note): Promise<void> => inTurn(async () => keep((await recall()).filter(({ about, text }) => about !== gone.about || text !== gone.text)));

/** As a model is told it; empty while there is nothing. */
export const printMemory = (notes: readonly Note[]): string => notes.map(({ about, text }) => `- ${about}: ${text}`).join('\n');

export const REMEMBER: AskTool = {
    name: 'remember',
    description: [
        'Keep what you learnt of this person for every ask after this one. You are told it each time, whichever model you run on, so it is short: one line a note, a rule or a fact that still holds next month.',
        'about: `them` is who they are and what they like (their name, their instruments, "Likes reverb short and dark"); `work` is how things are done here (what they call things, which knob is for what, what went wrong and what to do instead).',
        'All changes go in one call and are taken whole or refused whole. A note that says more than an old one takes its place with instead_of. To forget one, give instead_of and an empty note.',
        'Not: what you just did, what the patch or the song shows anyway, a wish for this song alone, a guess.',
    ].join('\n'),
    parameters: {
        type: 'object',
        properties: {
            changes: {
                type: 'array',
                items: {
                    type: 'object',
                    properties: {
                        about: { type: 'string', enum: ['them', 'work'] },
                        note: { type: 'string', description: `One line, at most ${LONGEST} letters. Empty to forget.` },
                        instead_of: { type: 'string', description: 'Words that are in one note there is, and in no other: that note goes.' },
                    },
                    required: ['about', 'note'],
                    additionalProperties: false,
                },
            },
        },
        required: ['changes'],
        additionalProperties: false,
    },
};

/** Carry out one use of {@link REMEMBER}. */
export const remember = (args: unknown): Promise<{ ok: boolean; text: string; learnt?: string[] }> => inTurn(() => change(args));

async function change(args: unknown): Promise<{ ok: boolean; text: string; learnt?: string[] }> {
    const { changes } = (args ?? {}) as { changes?: unknown };
    const no = (text: string) => ({ ok: false, text });
    if (!Array.isArray(changes) || !changes.length) return no('remember: `changes` is a list with at least one change in it.');
    let notes = [...(await recall())];
    const learnt: string[] = [];
    for (const change of changes as Array<Record<string, unknown> | null>) {
        const about: About = change?.about === 'them' ? 'them' : 'work';
        const text = String(change?.note ?? '').replace(/\s+/g, ' ').trim();
        const old = String(change?.instead_of ?? '').trim();
        if (!text && !old) return no('remember: a change has neither a note nor an old one to forget.');
        if (text.length > LONGEST) return no(`remember: a note is one line of at most ${LONGEST} letters, and this has ${text.length}: ${text}`);
        if (old) {
            const found = notes.filter((note) => note.text.includes(old));
            if (found.length !== 1) return no(`remember: ${found.length ? 'more than one note has' : 'no note has'} "${old}" in it. The notes:\n${printMemory(notes)}`);
            notes = notes.filter((note) => note !== found[0]);
        }
        if (!text || notes.some((note) => note.text === text)) continue;
        notes.push({ about, text });
        learnt.push(text);
    }
    for (const about of ['them', 'work'] as const) {
        const size = notes.reduce((sum, note) => sum + (note.about === about ? note.text.length : 0), 0);
        if (size > ROOM[about]) return no(`remember: there is room for ${ROOM[about]} letters about \`${about}\`, and this would be ${size}. Say several notes in one, or forget what matters least, all in one call. The notes:\n${printMemory(await recall())}`);
    }
    await keep(notes);
    return { ok: true, text: 'Kept.', learnt };
}
