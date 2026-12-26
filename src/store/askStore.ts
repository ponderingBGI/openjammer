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
import type { AskBefore, AskWords } from '../ai/ask/loop';
import type { Conversation, Link, TalkError } from '../ai/ask/talk';
import type { ToolAnswer } from '../ai/ask/runTool';
import type { AskTool } from '../ai/ask/toolbox';
import { printMemory, recall, REMEMBER, remember } from '../ai/memory';
import { isTauri } from '../ai/tauri';
import { programOf } from '../ai/assistant/programs';
import type { Call } from '../ai/assistant/call';
import { asSound, hears, wordsIn } from '../ai/voice/ear';
import type { CallLine } from '../ai/voice/talkback';
import { wasUndone } from './historyStore';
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
    /** Ask for something. Resolves to the ask's id once it is on its way, or null when it waits for an account. */
    ask: (words: AskWords) => Promise<number | null>;
    /** Take what was said, and ask for it once the words are known. The ask is there at once. */
    hear: (said: Said) => number;
    /** Call the assistant: the two talk until one ends it, and what it is told to do meanwhile are asks like any other. `about` is where they are as each begins, and `turns` talks for an assistant that holds no calls of its own. */
    call: (line: CallLine, about: () => Omit<AskWords, 'words' | 'spoken'>, onAsk: (id: number) => void, turns: (line: CallLine) => Call) => Call;
    /** Have what an ask needs ready, and with `calls` what a call needs: the first one then waits for nothing. */
    ready: (calls?: boolean) => Promise<void>;
    stop: (id: number) => void;
    /** Take a finished ask off the canvas. */
    clear: (id: number) => void;
    /** Let the ask that waits go. */
    drop: () => void;
}

/** How many asks before this one a model is told of. */
const TOLD_BEFORE = 4;

export const atWork = ({ phase }: Ask): boolean => phase === 'working' || phase === 'hearing';

const toolsOf = (all: readonly AskTool[]): AskTool[] => [...all.filter((tool) => !tool.desktop || isTauri()), REMEMBER];
/** What it knows; an ask goes on without when that cannot be read. */
const known = () => recall().then(printMemory, (error: unknown) => (logError('ask', 'What the assistant knows could not be read.', { error: String(error) }), ''));

const running = new Map<number, AbortController>();
/** What was asked and done, the latest last: what "louder" is about. */
let earlier: Array<AskBefore & { deed: object }> = [];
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
    const tell = (words: string, answer: string, touched: readonly string[], deed: object) => {
        earlier = [...earlier.slice(-TOLD_BEFORE), { words: words || 'What they said then', answer, touched, deed }];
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
            const done = await work.runAsk({
                account,
                tools: toolsOf(work.ASK_TOOLS),
                known: await known(),
                kinds: work.printKinds(kinds),
                patch: work.printAll(binding),
                inSong: work.printInSong(binding, ask.inSong),
                played: ask.asked === undefined ? '' : work.printPlayed(binding, ask.asked),
                ask,
                before: earlier.slice(-TOLD_BEFORE).map((one) => ({ ...one, undone: wasUndone(one.deed) })),
                run: (name, args, place) => (name === REMEMBER.name ? remember(args) : runAskTool(name, args, place)),
                signal: stop.signal,
                start,
                onText: (text) => change(ask.id, { text }),
                onTool: (name, answer) => used(ask.id, name, answer),
            });
            tell(ask.words, done.text, done.touched, done.deed);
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
    async function dial(line: CallLine, about: () => Omit<AskWords, 'words' | 'spoken'>, onAsk: (id: number) => void, onEnd: (why: string) => void, turns: (line: CallLine) => Call): Promise<Call> {
        const binding = useCoreRuntime.getState().binding;
        const account = await whoPays();
        const work = await loadAskWork();
        if (!binding) throw new work.TalkError('Openjammer is still starting.');
        if (!account) throw new work.TalkError('Choose your assistant in the settings first.');
        if (!(await work.holdsCalls(account))) return turns(line);
        const notes = await known();
        return work.holdCall({
            account,
            system: work.systemText(work.printKinds(binding.model().kinds)),
            tools: toolsOf(work.ASK_TOOLS),
            now: `${notes && `<known>\n${notes}\n</known>\n\n`}<patch>\n${work.printAll(binding) || '(empty)'}\n</patch>`,
            rate: line.rate,
            onUp: line.onUp,
            onVoice: line.onVoice,
            onEnd,
            onTurn: (words) => {
                const ask = begin({ ...about(), words, spoken: true }, 'working');
                const { at, inside, inSong, asked } = ask;
                const place = { at, inside, inSong, asked, label: words.slice(0, 60) };
                onAsk(ask.id);
                const now = () => get().asks.find((one) => one.id === ask.id);
                return {
                    more: (said) => change(ask.id, { words: `${now()?.words ?? words} ${said}`.trim() }),
                    run: async (name, args) => {
                        used(ask.id, name, null);
                        const answer = name === REMEMBER.name ? await remember(args) : await work.runAskTool(name, args, place);
                        used(ask.id, name, answer);
                        return answer;
                    },
                    text: (text) => change(ask.id, { text }),
                    done: (text) => {
                        const said = work.plain(text);
                        tell(now()?.words ?? words, said, now()?.touched ?? [], place);
                        change(ask.id, { phase: 'done', text: said });
                    },
                    failed: (why) => change(ask.id, { phase: 'failed', text: why }),
                    // They hung up on it, and need not be told.
                    left: () => get().clear(ask.id),
                };
            },
        });
    }

    return {
        asks: [],
        held: null,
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
        call: (line, about, onAsk, turns) => {
            let over = false;
            let call: Call | undefined;
            const end = (why: string) => {
                if (over) return;
                over = true;
                const ask = begin({ ...about(), words: '', spoken: true }, 'failed');
                change(ask.id, { text: why });
                onAsk(ask.id);
                line.onEnd();
            };
            dial(line, about, onAsk, end, turns).then(
                (made) => (over ? made.stop() : (call = made)),
                (error: unknown) => {
                    logError('ask', 'A call did not begin.', { error: error instanceof Error ? error.message : String(error) });
                    end(error instanceof Error && error.name === 'TalkError' ? error.message : 'The call did not begin.');
                },
            );
            return {
                hear: (sound, rate) => call?.hear(sound, rate),
                stop: () => {
                    over = true;
                    call?.stop();
                },
            };
        },
        ready: async (calls) => {
            const account = await whoPays();
            const binding = useCoreRuntime.getState().binding;
            const work = await loadAskWork();
            if (!account || !binding || !programOf(account.service)) return;
            const system = work.systemText(work.printKinds(binding.model().kinds));
            const tools = toolsOf(work.ASK_TOOLS);
            await Promise.all([work.readyAssistant(account, system, tools), calls && work.readyCall(account, system, tools)]);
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
    earlier = [];
    count = 0;
    start = undefined;
    useAskStore.setState({ asks: [], held: null });
}
