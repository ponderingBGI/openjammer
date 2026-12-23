/** The asks at work: side by side, held until somebody pays, and gone when stopped. */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAccount, type Account } from '../../ai/ask/account';
import { loadAskWork } from '../../ai/ask/loadWork';
import { TalkError, type Conversation, type Reply } from '../../ai/ask/talk';
import type { CoreGraphBinding } from '../../core/coreGraph';
import { useCoreRuntime } from '../../core/coreRuntime';
import { docFromLines } from '../../core/protocol';
import { _resetAsksForTests, _talkWith, useAskStore } from '../askStore';

let heard: { say: (words: string) => void; fail: (error: Error) => void };
vi.mock('../../ai/voice/recognise', () => ({
    prepareToRecognise: () => {},
    recognise: () => new Promise((say, fail) => (heard = { say, fail })),
}));

const ACCOUNT: Account = { service: 'own', url: 'http://x.test', key: '', model: 'm' };
const asks = () => useAskStore.getState().asks;
const ask = (words: string) => useAskStore.getState().ask({ words });

/** Models that answer when the test says so. */
let answers: Array<{ said: string; reply: (reply: Reply) => void; fail: (error: Error) => void }>;
// As in the app, where it is fetched while the person still types.
beforeAll(loadAskWork);
beforeEach(() => {
    answers = [];
    _resetAsksForTests();
    useAccount.setState({ account: ACCOUNT });
    useCoreRuntime.setState({ binding: { session: { insides: new Map() }, model: () => ({ kinds: new Map(), patch: docFromLines([]), layout: docFromLines([]) }) } as unknown as CoreGraphBinding });
    _talkWith(async (): Promise<Conversation> => {
        let said = '';
        return {
            say: (text) => void (said = text),
            answer: () => {},
            next: (signal) => new Promise((reply, fail) => {
                signal.addEventListener('abort', () => fail(signal.reason as Error));
                answers.push({ said, reply, fail });
            }),
        };
    });
});
afterEach(() => {
    _resetAsksForTests();
    useAccount.setState({ account: null });
    useCoreRuntime.setState({ binding: null });
});
const asked = (count: number) => vi.waitFor(() => expect(answers).toHaveLength(count));

describe('asks', () => {
    it('run side by side, and the later one may be done first', async () => {
        await ask('a bass');
        await ask('a drum');
        await asked(2);
        answers[1]!.reply({ text: 'Drum.', calls: [] });
        await vi.waitFor(() => expect(asks().map(({ words, phase }) => [words, phase])).toEqual([['a bass', 'working'], ['a drum', 'done']]));
        // What is done makes room for the next one; what is at work stays, and is told of what was.
        await ask('louder');
        await asked(3);
        expect(asks().map(({ words }) => words)).toEqual(['a bass', 'louder']);
        expect(answers[2]!.said).toContain('"a drum" - Drum.');
    });

    it('wait for an account, and go off by themselves once there is one', async () => {
        useAccount.setState({ account: null });
        expect(await ask('a bass')).toBeNull();
        expect(useAskStore.getState().held?.words).toBe('a bass');
        useAccount.setState({ account: ACCOUNT });
        await asked(1);
        expect(useAskStore.getState().held).toBeNull();
        expect(asks()).toHaveLength(1);
    });

    it('come back to be held, with the reason, when the account does not pay', async () => {
        await ask('a bass');
        await asked(1);
        answers[0]!.fail(new TalkError('No credit.', true));
        await vi.waitFor(() => expect(useAskStore.getState().held).toMatchObject({ words: 'a bass', why: 'No credit.' }));
        expect(asks()).toEqual([]);
        expect(useAccount.getState().account).toBeNull();
    });

    it('are gone when stopped, and stay to be read when they failed', async () => {
        const id = await ask('a bass');
        await ask('a drum');
        await asked(2);
        useAskStore.getState().stop(id!);
        expect(asks().map(({ words }) => words)).toEqual(['a drum']);
        answers[1]!.fail(new TalkError('No connection to the service.'));
        await vi.waitFor(() => expect(asks()[0]).toMatchObject({ phase: 'failed', text: 'No connection to the service.' }));
    });

    it('are none when nothing was said', async () => {
        expect(await ask('  ')).toBeNull();
        expect(useAskStore.getState().held).toBeNull();
    });

    describe('said aloud', () => {
        const hear = (command: (words: string) => string | undefined = () => undefined) => useAskStore.getState().hear({ sound: new Float32Array(1), about: { pointing: 'osc' }, command });

        it('are there before the words are, and go to work once they are', async () => {
            hear();
            expect(asks()).toMatchObject([{ phase: 'hearing', words: '' }]);
            heard.say('Louder.');
            await asked(1);
            expect(asks()).toMatchObject([{ phase: 'working', words: 'Louder.', spoken: true, pointing: 'osc' }]);
        });

        it('are a command when they are its name, and need no account', async () => {
            useAccount.setState({ account: null });
            hear((words) => (words === 'Undo.' ? 'Undo' : undefined));
            heard.say('Undo.');
            await vi.waitFor(() => expect(asks()).toMatchObject([{ phase: 'done', text: 'Undo' }]));
            expect(answers).toEqual([]);
            expect(useAskStore.getState().held).toBeNull();
        });

        it('wait for an account with their words', async () => {
            useAccount.setState({ account: null });
            hear();
            heard.say('A bass.');
            await vi.waitFor(() => expect(useAskStore.getState().held).toMatchObject({ words: 'A bass.', spoken: true, pointing: 'osc' }));
            expect(asks()).toEqual([]);
        });

        it('do nothing once they are stopped, and say when there was nothing in them', async () => {
            const command = vi.fn(() => undefined);
            useAskStore.getState().stop(hear(command));
            heard.say('A bass.');
            await Promise.resolve();
            expect(asks()).toEqual([]);
            expect(command).not.toHaveBeenCalled();
            hear();
            heard.say('');
            await vi.waitFor(() => expect(asks()).toMatchObject([{ phase: 'failed', text: 'I heard no words.' }]));
        });
    });
});
