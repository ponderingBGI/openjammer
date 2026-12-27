/**
 * What the person has asked for, by voice or by hand: each ask runs on its
 * own in the background, several at once, and the canvas shows it where it
 * works. An ask made before anybody can pay for it waits here (`held`) and
 * goes off by itself once there is an account.
 */

import { create } from 'zustand';
import { useCoreRuntime } from '../core/coreRuntime';
import { offerToRemember, remembered, signOut, useAccount, type Account } from '../ai/ask/account';
import { loadAskWork } from '../ai/ask/loadWork';
import type { AskWords } from '../ai/ask/loop';
import { noteIsDue, noteKept, nothingSaid, nowSaid, saidBefore } from '../ai/ask/said';
import type { Conversation, Link, TalkError } from '../ai/ask/talk';
import type { ToolAnswer } from '../ai/ask/runTool';
import type { AskTool } from '../ai/ask/toolbox';
import { printMemory, recall, REMEMBER, remember } from '../ai/memory';
import { isTauri } from '../ai/tauri';
import { lookForModels } from '../ai/assistant/models';
import { programOf } from '../ai/assistant/programs';
import type { Call } from '../ai/assistant/call';
import { asSound, hears, samplesOf, wordsIn } from '../ai/voice/ear';
import type { Begun } from '../ai/voice/talkback';
import { saying, seen } from '../ai/voice/loudness';
import type { CallLine } from '../ai/voice/talkback';
import type { WordedLine } from '../ai/voice/turns';
import { logError } from '../utils/log';

/** `hearing`: it was said, and the words are not known yet. */
export type AskPhase = 'hearing' | 'working' | 'done' | 'failed';

export interface Ask extends AskWords {
    id: number;
    phase: AskPhase;
    /** What the model says, or why it failed. */
    text: string;
    /** Where the person can change why it failed. */
    link?: Link;
    /** The nodes it worked on, the latest last. */
    touched: string[];
    changed: boolean;
    /** What it learnt of the person on the way. */
    learnt?: string[];
    /** The tool it uses, or used last. */
    doing?: string;
    /** How much of the speech model is here, 0 to 1, the first time. */
    fetched?: number;
    /** There were no words in what was heard. */
    unheard?: boolean;
}

/** A conversation that is on. */
export interface Talk {
    /** Whether it hears them already. */
    up: boolean;
    /** What each of the two said last, as far as it is known: it grows as they speak. */
    theirs: string;
    its: string;
    /** How loud each of them is at this moment, 0 to 1. */
    hears: () => number;
    says: () => number;
    /** The asks after this one were made in it. */
    since: number;
    /** It does not hear them now. It goes on with what it is at, and answers. */
    muted: boolean;
    /** Mute their microphone, or open it again. */
    press: () => void;
    /** Leave: at once, or once what it is at is done and said. */
    end: () => void;
    /** Leave now, whatever it is at. */
    hangUp: () => void;
}

/** Something said, that may turn out to be the name of a command. */
interface Said {
    sound: Float32Array<ArrayBuffer>;
    /** The words, where somebody heard them live; null when nobody did after all. */
    words?: Promise<string | null>;
    about: Omit<AskWords, 'words' | 'spoken'>;
    /** Runs the command that has this name, and says which; undefined when none has. */
    command: (words: string) => string | undefined;
}

interface AskState {
    asks: Ask[];
    /** An ask that waits for an account, and why the last one did not do. */
    held: (AskWords & { why?: string }) | null;
    /** The conversation that is on, if any. */
    talk: Talk | null;
    /** Ask for something. Resolves to the ask's id once it is on its way, or null when it waits for an account. */
    ask: (words: AskWords) => Promise<number | null>;
    /** Take what was said, and ask for it once the words are known. The ask is there at once. */
    hear: (said: Said) => number;
    /** Whether there is somebody to ask. */
    pays: () => Promise<boolean>;
    /** Call the assistant: the two talk until one ends it, and what it is told to do meanwhile are asks like any other. `about` is where they are as each begins, and `turns` talks for an assistant that holds no calls of its own. */
    call: (line: CallLine, about: () => Omit<AskWords, 'words' | 'spoken'>, turns: (line: WordedLine) => Call) => Begun;
    /** Have what an ask or a call needs ready: the first one then waits for nothing. */
    ready: () => Promise<void>;
    /** What was said is past: the next ask begins a new conversation. What it knows of them stays. */
    anew: () => Promise<void>;
    stop: (id: number) => void;
    /** Take a finished ask off the canvas. */
    clear: (id: number) => void;
    /** Let the ask that waits go. */
    drop: () => void;
}

/** So soon after something is done the voice of a call begins to say so. */
const SAYS_SO_MS = 1_800;
/** Muted and with nothing to do for so long, a conversation is over. The next press begins another. */
const FORGOTTEN_S = 300;
/** Left while it was at something: so long after that was done, and said aloud. */
const LEAVES_S = 8;
export const atWork = ({ phase }: Ask): boolean => phase === 'working' || phase === 'hearing';

const toolsOf = (all: readonly AskTool[]): AskTool[] => [...all.filter((tool) => !tool.desktop || isTauri()), REMEMBER];
/** What it knows; an ask goes on without when that cannot be read. */
const known = () => recall().then(printMemory, (error: unknown) => (logError('ask', 'What the assistant knows could not be read.', { error: String(error) }), ''));

const running = new Map<number, AbortController>();
let count = 0;
/** Accounts that have answered once: only a key that works is worth keeping. */
const proven = new WeakSet<Account>();
let start: ((account: Account, system: string, tools: readonly AskTool[]) => Promise<Conversation>) | undefined;

export const useAskStore = create<AskState>()((set, get) => {
    const change = (id: number, part: Partial<Ask>) => set((state) => ({ asks: state.asks.map((ask) => (ask.id === id ? { ...ask, ...part } : ask)) }));

    /** A tool is used for this ask, or has answered. */
    function used(id: number, name: string, answer: ToolAnswer | null): void {
        if (!answer) return change(id, { doing: name });
        const now = get().asks.find((one) => one.id === id);
        const fresh = answer.touched ?? [];
        if (now) change(id, { text: '', touched: [...now.touched.filter((one) => !fresh.includes(one)), ...fresh], changed: now.changed || answer.changed === true, learnt: [...(now.learnt ?? []), ...(answer.learnt ?? [])] });
    }
    const note = async (args: unknown) => {
        const answer = await remember(args);
        if (answer.ok) noteKept();
        return answer;
    };

    async function run(ask: Ask, account: Account): Promise<void> {
        const binding = useCoreRuntime.getState().binding;
        if (!binding) return change(ask.id, { phase: 'failed', text: 'Openjammer is still starting.' });
        const stop = new AbortController();
        running.set(ask.id, stop);
        let work: Awaited<ReturnType<typeof loadAskWork>> | undefined;
        try {
            work = await loadAskWork();
            stop.signal.throwIfAborted();
            const { runAskTool } = work;
            const { kinds } = binding.model();
            const before = saidBefore();
            const done = await work.runAsk({
                account,
                tools: toolsOf(work.ASK_TOOLS),
                known: await known(),
                kinds: work.printKinds(kinds),
                patch: work.printAll(binding),
                inSong: work.printInSong(binding, ask.inSong),
                played: ask.asked === undefined ? '' : work.printPlayed(binding, ask.asked),
                ask,
                before,
                keeps: noteIsDue(),
                run: (name, args, place) => (name === REMEMBER.name ? note(args) : runAskTool(name, args, place)),
                signal: stop.signal,
                start,
                onText: (text) => change(ask.id, { text }),
                onTool: (name, answer) => used(ask.id, name, answer),
            });
            nowSaid({ words: ask.words || 'What they said then', answer: done.text, touched: done.touched, deed: done.deed, in: done.in }, before);
            change(ask.id, { phase: 'done', text: done.text, touched: done.touched, changed: done.changed });
            if (!proven.has(account)) {
                proven.add(account);
                void offerToRemember(account);
            }
        } catch (error) {
            if (stop.signal.aborted) return get().clear(ask.id);
            const told: TalkError | null = work && error instanceof work.TalkError ? error : null;
            if (!told) logError('ask', 'An ask failed.', { error: error instanceof Error ? error.message : String(error) });
            // What was only heard cannot be asked again.
            if (told?.account && ask.words && useAccount.getState().account === account) {
                // The account does not pay: the ask waits for one that does.
                void signOut().catch(() => {});
                get().clear(ask.id);
                set({ held: { ...wordsOf(ask), why: told.message } });
                return;
            }
            change(ask.id, { phase: 'failed', text: told ? told.message : 'That did not work.', link: told?.link });
        } finally {
            running.delete(ask.id);
        }
    }

    const wordsOf = ({ words, spoken, at, inside, pointing, chosen, inSong, asked }: AskWords): AskWords => ({ words, spoken, at, inside, pointing, chosen, inSong, asked });

    async function whoPays(): Promise<Account | null> {
        const { account } = useAccount.getState();
        if (account) return account;
        const kept = await remembered();
        if (kept) useAccount.setState({ account: kept });
        return kept;
    }

    function begin(asked: AskWords, phase: AskPhase): Ask {
        const ask: Ask = { ...wordsOf(asked), words: asked.words.trim(), id: ++count, phase, text: '', touched: [], changed: false };
        // What is done and said makes room; what is still at work stays.
        set((state) => ({ asks: [...state.asks.filter(atWork), ask] }));
        return ask;
    }

    async function understand(ask: Ask, { sound, words: live, command }: Said): Promise<void> {
        /** Stopped before it was understood. */
        const gone = () => !get().asks.some((one) => one.id === ask.id);
        const now = useAccount.getState().account;
        if (now && hears(now)) {
            change(ask.id, { phase: 'working' });
            return run({ ...ask, sound: asSound(sound) }, now);
        }
        let words: string;
        try {
            words = (live && await live) || await wordsIn(sound, (fetched) => change(ask.id, { fetched }));
        } catch (error) {
            logError('ask', 'Speech was not recognised.', { error: error instanceof Error ? error.message : String(error) });
            return change(ask.id, { phase: 'failed', text: navigator.onLine ? 'I could not listen.' : 'The first time, listening needs a connection.' });
        }
        if (gone()) return;
        if (!words) return change(ask.id, { phase: 'failed', text: 'I heard no words.', unheard: true });
        const ran = command(words);
        if (ran) return change(ask.id, { phase: 'done', words, text: ran });
        change(ask.id, { phase: 'working', words });
        const account = await whoPays();
        if (gone()) return;
        const heard = { ...ask, words };
        if (account) return run(heard, account);
        get().clear(ask.id);
        set({ held: wordsOf(heard) });
    }

    /** Take up the call. Throws what the person is told when there is none. */
    async function dial(line: WordedLine, about: () => Omit<AskWords, 'words' | 'spoken'>, onEnd: (why: string) => void, turns: (line: WordedLine) => Call): Promise<Call> {
        const binding = useCoreRuntime.getState().binding;
        const account = await whoPays();
        const work = await loadAskWork();
        if (!binding) throw new work.TalkError('Openjammer is still starting.');
        if (!account) throw new work.TalkError('Choose your assistant in the settings first.');
        if (!(await work.holdsCalls(account))) return turns(line);
        const notes = await known();
        const { inSong, ...begins } = about();
        /** The conversation it is held in. */
        let where: string | undefined;
        return work.holdCall({
            account,
            system: work.systemText(work.printKinds(binding.model().kinds)),
            tools: toolsOf(work.ASK_TOOLS),
            now: (name) => {
                where = name;
                const now = { ask: begins, before: work.unheard(saidBefore(), name), known: notes, keeps: noteIsDue(), inSong: work.printInSong(binding, inSong), played: '' };
                const told = (patch: string) => work.stateText({ ...now, patch }).join('\n\n');
                return told(work.shortened(work.printAll(binding), work.CALL_ROOM - new TextEncoder().encode(told('')).length));
            },
            rate: line.rate,
            onUp: line.onUp,
            onVoice: line.onVoice,
            onWords: line.onWords,
            onEnd,
            onTurn: (words) => {
                const ask = begin({ ...about(), words, spoken: true }, 'working');
                const { at, inside, inSong, asked } = ask;
                const place = { at, inside, inSong, asked, label: words.slice(0, 60) };
                const now = () => get().asks.find((one) => one.id === ask.id);
                return {
                    more: (said) => change(ask.id, { words: `${now()?.words ?? words} ${said}`.trim() }),
                    run: async (name, args) => {
                        used(ask.id, name, null);
                        const answer = name === REMEMBER.name ? await note(args) : await work.runAskTool(name, args, place);
                        used(ask.id, name, answer);
                        return answer;
                    },
                    text: (text) => change(ask.id, { text }),
                    done: (text) => {
                        const said = work.plain(text);
                        nowSaid({ words: now()?.words || words || 'What they said then', answer: said, touched: now()?.touched ?? [], deed: place, in: where });
                        change(ask.id, { phase: 'done', text: said });
                        // The voice mostly says it in its own words. Where it keeps silent, it is read.
                        const { its } = get().talk ?? {};
                        setTimeout(() => said && get().talk?.its === its && line.onWords('it', said), SAYS_SO_MS);
                    },
                    failed: (why) => {
                        change(ask.id, { phase: 'failed', text: why });
                        line.onWords('it', why);
                    },
                    // They hung up on it, and need not be told.
                    left: () => get().clear(ask.id),
                };
            },
        });
    }

    return {
        asks: [],
        held: null,
        talk: null,
        ask: async (asked) => {
            if (!asked.words.trim()) return null;
            const account = await whoPays();
            if (!account) {
                set({ held: asked });
                return null;
            }
            const ask = begin(asked, 'working');
            set({ held: null });
            void run(ask, account);
            return ask.id;
        },
        hear: (said) => {
            const ask = begin({ ...said.about, words: '', spoken: true }, 'hearing');
            void understand(ask, said);
            return ask.id;
        },
        pays: async () => (await whoPays()) !== null,
        call: (line, about, turns) => {
            let over = false;
            let call: Call | undefined;
            /** It is there, but no sound of theirs came yet. */
            let answered = false;
            let theirs = 0;
            const its = saying();
            let muted = false;
            let leaves = false;
            let watch: ReturnType<typeof setInterval> | undefined;
            const working = () => get().asks.some((ask) => ask.id > talk.since && atWork(ask));
            const talk: Talk = {
                up: false,
                theirs: '',
                its: '',
                hears: () => theirs,
                says: its.level,
                since: count,
                muted,
                press: line.press,
                end: () => {
                    // Pressed once more, they mean it.
                    if (leaves || !working()) return line.hangUp();
                    leaves = true;
                    if (!muted) line.press();
                },
                hangUp: line.hangUp,
            };
            const tell = (part: Partial<Talk>) => set((state) => (over || !state.talk || state.talk.since !== talk.since ? {} : { talk: { ...state.talk, ...part } }));
            const finish = () => {
                // What it answered was read there; what it is still at goes on by itself.
                set((state) => ({ talk: null, asks: state.asks.filter((ask) => ask.id <= talk.since || atWork(ask)) }));
                over = true;
                clearInterval(watch);
            };
            const end = (why: string) => {
                if (over) return;
                // Nobody was talking with it any more: nothing is lost.
                if (muted && !working()) return line.hangUp();
                call?.stop();
                finish();
                const ask = begin({ ...about(), words: '', spoken: true }, 'failed');
                change(ask.id, { text: why });
                line.onEnd();
            };
            set({ talk });
            const worded: WordedLine = {
                ...line,
                onUp: () => {
                    answered = true;
                    line.onUp();
                },
                onVoice: (sound) => {
                    its.add(samplesOf(sound), line.rate);
                    line.onVoice(sound);
                },
                onHush: () => {
                    its.hush();
                    line.onHush();
                },
                onWords: (who, words) => {
                    if (who === 'it') return tell({ its: words });
                    const { theirs: before = '' } = get().talk ?? {};
                    // Something new they say: the answer to what was before is past.
                    tell(words && before && words.startsWith(before) ? { theirs: words } : words === before ? {} : { theirs: words, its: '' });
                },
            };
            dial(worded, about, end, turns).then(
                (made) => (over ? made.stop() : (call = made)),
                (error: unknown) => {
                    logError('ask', 'A call did not begin.', { error: error instanceof Error ? error.message : String(error) });
                    end(error instanceof Error && error.name === 'TalkError' ? error.message : 'The call did not begin.');
                },
            );
            return {
                hear: (sound, rate) => {
                    if (over) return;
                    theirs = seen(sound);
                    if (answered && !get().talk?.up) tell({ up: true });
                    call?.hear(sound, rate);
                },
                mute: (on) => {
                    if (over) return;
                    muted = on;
                    leaves &&= on;
                    theirs = 0;
                    tell({ muted });
                    clearInterval(watch);
                    if (!on) return;
                    // What they were saying is said.
                    call?.hear(new Float32Array(line.rate), line.rate);
                    let idle = 0;
                    watch = setInterval(() => {
                        idle = working() || its.level() > 0 ? 0 : idle + 1;
                        if (idle >= (leaves ? LEAVES_S : FORGOTTEN_S)) line.hangUp();
                    }, 1_000);
                },
                stop: () => {
                    if (over) return;
                    call?.stop();
                    finish();
                },
                lost: end,
            };
        },
        ready: async () => {
            const account = await whoPays();
            const program = account && programOf(account.service);
            // What it can be set to is found by name before its settings are ever opened.
            if (program) void lookForModels(program);
            const binding = useCoreRuntime.getState().binding;
            const work = await loadAskWork();
            if (!program || !binding) return;
            // One and the same is asked by words and called.
            await work.readyAssistant(account, work.systemText(work.printKinds(binding.model().kinds)), toolsOf(work.ASK_TOOLS));
        },
        anew: async () => {
            (await loadAskWork()).beginAnew();
            nothingSaid();
            await get().ready();
        },
        stop: (id) => {
            running.get(id)?.abort();
            get().clear(id);
        },
        clear: (id) => set((state) => ({ asks: state.asks.filter((ask) => ask.id !== id) })),
        drop: () => set({ held: null }),
    };
});

// The moment there is an account, the ask that waited for one goes off.
useAccount.subscribe(({ account }) => {
    const { held, ask } = useAskStore.getState();
    if (account && held) void ask(held);
});

/** Whether an ask that is still at work has touched this node: its card shows it. */
export function useIsAgentPending(nodeId: string): boolean {
    return useAskStore((state) => state.asks.some((ask) => ask.phase === 'working' && ask.touched.includes(nodeId)));
}

/** For tests: talk to this instead of a service. */
export function _talkWith(conversation: typeof start): void {
    start = conversation;
}

/** For tests: nothing asked, nothing remembered. */
export function _resetAsksForTests(): void {
    for (const stop of running.values()) stop.abort();
    running.clear();
    nothingSaid();
    count = 0;
    start = undefined;
    useAskStore.setState({ asks: [], held: null, talk: null });
}
