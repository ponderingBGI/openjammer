/**
 * The assistant a person uses already, as the desktop app runs it
 * (`src-tauri/src/assistant/`): their own Claude Code, Codex or Pi. A page in
 * a browser cannot start a program, and has none of this.
 */

import { create } from 'zustand';
import { tauriBridge } from '../../core/desktopBridge';
import type { AskTool } from '../ask/toolbox';

export type Program = 'claude' | 'codex' | 'pi' | 'agy';

/** Which of them are here, and how far they may reach. */
export interface Reach {
    here: Program[];
    /** The folder it works in; null when it has Openjammer alone. */
    folder: string | null;
    /** It acts without asking first. */
    unasked: boolean;
}

const NOTHING: Reach = { here: [], folder: null, unasked: false };

export const useReach = create<Reach>(() => NOTHING);

/** Any line one of them writes: read only as far as a word of it is known. */
export type Line = Record<string, unknown>;

/** What comes from one that runs. */
export type FromAssistant = { line: Line } | { call: number; name: string; args: Record<string, unknown> | null } | { ended: string };

const invoke = async <T>(command: string, args?: Record<string, unknown> | Uint8Array): Promise<T> => {
    const bridge = tauriBridge();
    if (!bridge) throw new Error('Only the desktop app can start an assistant.');
    return bridge.invoke<T>(command, args);
};

/** The shell's own commands about the programs. */
export const invokeAssistant = invoke;

async function reach(command: string, args?: Record<string, unknown>): Promise<Reach> {
    const now = await invoke<Reach>(command, args);
    useReach.setState(now);
    return now;
}

/** Look again: one may have been installed since. */
export const lookForAssistants = (): Promise<Reach> => (tauriBridge() ? reach('assistant_state') : Promise.resolve(NOTHING));
/** The person picks the folder in the system's own dialog. */
export const pickFolder = () => reach('assistant_folder');
export const openjammerAlone = () => reach('assistant_sandbox');
/** Turning it on is asked about by the system too. */
export const actUnasked = (on: boolean) => reach('assistant_unasked', { on });

const running = new Map<number, (from: FromAssistant) => void>();
/** What came before the page knew the number of the one it is from. */
const early = new Map<number, FromAssistant[]>();
let following: Promise<unknown> | undefined;

export interface Pipe {
    say: (line: Line) => void;
    answer: (call: number, ok: boolean, text: string) => void;
    /** Resolves once it has ended: only then may another go on where it was. */
    close: () => Promise<void>;
    /** It knows what was said before: it goes on in its last conversation. */
    on: boolean;
}

/**
 * Where one begins: where the last one was, anew, or beside one that is at
 * something, with nothing of it kept. A job is beside too, and is kept for
 * itself: `job` begins one, `job-on` goes on in it.
 */
export type Begin = 'on' | 'anew' | 'aside' | 'job' | 'job-on';

/** The model one runs on, and how long it thinks, as its program calls both; empty is what it is set to. */
export interface Mind {
    model: string;
    level: string;
}

export async function openAssistant(who: Program, { model, level }: Mind, instructions: string, tools: readonly AskTool[], begin: Begin, hear: (from: FromAssistant) => void): Promise<Pipe> {
    following ??= tauriBridge()?.listen<FromAssistant & { id: number }>('assistant', ({ id, ...from }) => {
        const to = running.get(id);
        if (to) to(from as FromAssistant);
        else early.set(id, [...(early.get(id) ?? []), from as FromAssistant].slice(-50));
    });
    await following;
    const start = (how: Begin) => invoke<{ id: number; on: boolean }>('assistant_open', { begin: how, who, model, level, instructions, tools: tools.map(({ name, description, parameters }) => ({ name, description, parameters })) });
    const { id, on } = await start(begin).catch((error: unknown) => {
        // An app from before there were jobs keeps none.
        if (begin.startsWith('job') && String(error).includes('unknown variant')) return start('aside');
        throw error;
    });
    running.set(id, hear);
    early.get(id)?.forEach(hear);
    early.clear();
    return {
        // One that does not listen any more has ended, and says so.
        say: (line) => void invoke('assistant_say', { id, line }).catch((error: unknown) => hear({ ended: String(error) })),
        answer: (call, ok, text) => void invoke('assistant_answer', { call, ok, text }).catch(() => {}),
        close: () => {
            running.delete(id);
            return invoke<void>('assistant_close', { id }).catch(() => {});
        },
        on,
    };
}

// ---- ears ------------------------------------------------------------------------------

export const openEar = (language: string, asks: boolean) => invoke<void>('assistant_ear_open', { language, asks });
export const earHears = (sound: Uint8Array) => invoke<void>('assistant_ear_hear', sound);
export const earStops = () => invoke<string>('assistant_ear_stop');
export const closeEar = () => invoke<void>('assistant_ear_close');
/** The words in a WAV file, by the person's Superwhisper. */
export const transcribe = (wav: Uint8Array) => invoke<string>('assistant_transcribe', wav);

// ---- a voice call ----------------------------------------------------------------------

/** What comes from the other end of the line. `sound` is what a patch takes (`CoreSession.pour`). */
export type FromLine = { up: true } | { sound: string } | { ended: string };

let line: { number: number; hear: (from: FromLine) => void } | undefined;
let onLine: Promise<unknown> | undefined;

/** Take up the line for a call. Resolves to what is offered to the other side; `rate` is what the patch runs at. */
export async function openLine(rate: number, hear: (from: FromLine) => void): Promise<string> {
    onLine ??= tauriBridge()?.listen<FromLine & { line: number }>('assistant-call', (from) => {
        if (from.line === line?.number) line.hear(from);
    });
    await onLine;
    const { line: number, sdp } = await invoke<{ line: number; sdp: string }>('assistant_call_open', { rate });
    line = { number, hear };
    return sdp;
}
export const answerLine = (sdp: string) => invoke<void>('assistant_call_answer', { sdp });
export const lineHears = (sound: Uint8Array) => invoke<void>('assistant_call_hear', sound);
export function closeLine(): void {
    line = undefined;
    void invoke('assistant_call_close').catch(() => {});
}
