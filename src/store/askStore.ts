/**
 * What the person has asked for, by voice or by hand: each ask runs on its
 * own in the background, several at once, and the canvas shows it where it
 * works. An ask made before anybody can pay for it waits here (`held`) and
 * goes off by itself once there is an account.
 */

import { create } from 'zustand';
import { useCoreRuntime } from '../core/coreRuntime';
import { offerToRemember, remembered, signOut, useAccount, type Account } from '../ai/ask/account';
import { runAsk, type AskBefore, type AskWords } from '../ai/ask/loop';
import { printKinds, printPatch } from '../ai/ask/patchText';
import { runAskTool } from '../ai/ask/runTool';
import { TalkError, type Conversation } from '../ai/ask/talk';
import { ASK_TOOLS, type AskTool } from '../ai/ask/toolbox';
import { isTauri } from '../ai/tauri';
import { logError } from '../utils/log';

export type AskPhase = 'working' | 'done' | 'failed';

export interface Ask extends AskWords {
    id: number;
    phase: AskPhase;
    /** What the model says, or why it failed. */
    text: string;
    /** The nodes it worked on, the latest last. */
    touched: string[];
    changed: boolean;
    /** The tool it uses, or used last. */
    doing?: string;
}

interface AskState {
    asks: Ask[];
    /** An ask that waits for an account, and why the last one did not do. */
    held: (AskWords & { why?: string }) | null;
    /** Ask for something. Resolves to the ask's id once it is on its way, or null when it waits for an account. */
    ask: (words: AskWords) => Promise<number | null>;
    stop: (id: number) => void;
    /** Take a finished ask off the canvas. */
    clear: (id: number) => void;
    /** Let the ask that waits go. */
    drop: () => void;
}

/** How many asks before this one a model is told of. */
const TOLD_BEFORE = 4;

const running = new Map<number, AbortController>();
/** What was asked and done, the latest last: what "louder" is about. */
let earlier: AskBefore[] = [];
let count = 0;
/** Accounts that have answered once: only a key that works is worth keeping. */
const proven = new WeakSet<Account>();
let start: ((account: Account, system: string, tools: readonly AskTool[]) => Promise<Conversation>) | undefined;

export const useAskStore = create<AskState>()((set, get) => {
    const change = (id: number, part: Partial<Ask>) => set((state) => ({ asks: state.asks.map((ask) => (ask.id === id ? { ...ask, ...part } : ask)) }));

    async function run(ask: Ask, account: Account): Promise<void> {
        const binding = useCoreRuntime.getState().binding;
        if (!binding) return change(ask.id, { phase: 'failed', text: 'Openjammer is still starting.' });
        const stop = new AbortController();
        running.set(ask.id, stop);
        try {
            const { kinds } = binding.model();
            const done = await runAsk({
                account,
                tools: ASK_TOOLS.filter((tool) => !tool.desktop || isTauri()),
                kinds: printKinds(kinds),
                patch: printPatch(binding.model()),
                ask,
                before: earlier.slice(-TOLD_BEFORE),
                run: runAskTool,
                signal: stop.signal,
                start,
                onText: (text) => change(ask.id, { text }),
                onTool: (name, answer) => {
                    if (!answer) return change(ask.id, { doing: name });
                    const now = get().asks.find((one) => one.id === ask.id);
                    const fresh = answer.touched ?? [];
                    if (now) change(ask.id, { text: '', touched: [...now.touched.filter((id) => !fresh.includes(id)), ...fresh], changed: now.changed || answer.changed === true });
                },
            });
            earlier = [...earlier.slice(-TOLD_BEFORE), { words: ask.words, answer: done.text, touched: done.touched }];
            change(ask.id, { phase: 'done', ...done });
            if (!proven.has(account)) {
                proven.add(account);
                void offerToRemember(account);
            }
        } catch (error) {
            if (stop.signal.aborted) return get().clear(ask.id);
            const told = error instanceof TalkError;
            if (!told) logError('ask', 'An ask failed.', { error: error instanceof Error ? error.message : String(error) });
            if (told && error.account && useAccount.getState().account === account) {
                // The account does not pay: the ask waits for one that does.
                signOut();
                get().clear(ask.id);
                set({ held: { ...wordsOf(ask), why: error.message } });
                return;
            }
            change(ask.id, { phase: 'failed', text: told ? error.message : 'That did not work.' });
        } finally {
            running.delete(ask.id);
        }
    }

    const wordsOf = ({ words, spoken, at, pointing, chosen }: AskWords): AskWords => ({ words, spoken, at, pointing, chosen });

    return {
        asks: [],
        held: null,
        ask: async (asked) => {
            if (!asked.words.trim()) return null;
            let account = useAccount.getState().account;
            if (!account) {
                account = await remembered();
                if (account) useAccount.setState({ account });
            }
            if (!account) {
                set({ held: asked });
                return null;
            }
            const ask: Ask = { ...wordsOf(asked), words: asked.words.trim(), id: ++count, phase: 'working', text: '', touched: [], changed: false };
            // What is done and said makes room; what is still at work stays.
            set((state) => ({ held: null, asks: [...state.asks.filter((one) => one.phase === 'working'), ask] }));
            void run(ask, account);
            return ask.id;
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
