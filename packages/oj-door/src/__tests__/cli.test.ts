/** The tools from a command line. */

import { expect, it, vi } from 'vitest';
import { ASK_TOOLS } from '../../../../src/ai/ask/toolbox';
import { argumentsOf, runCommand } from '../cli';

const tool = (name: string) => ASK_TOOLS.find((one) => one.name === name)!;

it('reads the words in the order of the tool, and by their names', () => {
    expect(argumentsOf(tool('look'), ['node', 'synth'])).toEqual({ what: 'node', of: 'synth' });
    expect(argumentsOf(tool('listen'), ['Chorus', 'only=lead', 'question=too bright?'])).toEqual({ from: 'Chorus', only: 'lead', question: 'too bright?' });
    expect(argumentsOf(tool('listen'), ['now=true'])).toEqual({ now: true });
    expect(argumentsOf(tool('transport'), ['tempo', 'bpm=90'])).toEqual({ do: 'tempo', bpm: 90 });
    expect(argumentsOf(tool('transport'), ['tempo', 'bpm=fast'])).toBe('bpm is a number, not fast.');
    expect(argumentsOf(tool('look'), ['{"what":"patch"}'])).toEqual({ what: 'patch' });
});

it('takes the lines of an edit as they are, or from a pipe', async () => {
    expect(argumentsOf(tool('edit'), ['tempo 1=120 9=90', 'loop 1 4'])).toEqual({ lines: 'tempo 1=120 9=90\nloop 1 4' });
    const call = vi.fn(async () => ({ ok: true, text: 'Done.' }));
    const pages = { call, isIn: false, letIn: async () => null };
    expect(await runCommand(['edit', '-'], pages, async () => 'loop 1 4')).toEqual({ ok: true, text: 'Done.' });
    expect(call).toHaveBeenCalledWith('edit', { lines: 'loop 1 4' });
});

it('says what there is, and why nobody let it in', async () => {
    const pages = { call: async () => ({ ok: true, text: '' }), isIn: false, letIn: async () => ({ ok: false, text: 'not open' }) };
    expect((await runCommand(['help'], pages, async () => '')).text).toContain('look [patch|song|lines|kinds|node|mix|sound] [of]');
    expect((await runCommand(['sing'], pages, async () => '')).ok).toBe(false);
    expect(await runCommand(['look', 'patch'], pages, async () => '')).toEqual({ ok: false, text: 'not open' });
});
