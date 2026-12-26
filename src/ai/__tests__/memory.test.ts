/** What the assistant learns stays, stays small, and is the person's to change. */

import { beforeEach, expect, it } from 'vitest';
import { printMemory, recall, remember, useMemory } from '../memory';

beforeEach(() => {
    localStorage.clear();
    useMemory.setState({ notes: [] });
});

it('keeps a note for the next time, lets a better one take its place, and forgets', async () => {
    expect(await remember({ changes: [{ about: 'them', note: 'Likes reverb short' }, { about: 'work', note: 'Pad 8 is for talking' }] })).toMatchObject({ ok: true, learnt: ['Likes reverb short', 'Pad 8 is for talking'] });
    useMemory.setState({ notes: [] });
    expect(printMemory(await recall())).toBe('- them: Likes reverb short\n- work: Pad 8 is for talking');
    await remember({ changes: [{ about: 'them', note: 'Likes reverb short and dark', instead_of: 'reverb' }, { about: 'work', note: '', instead_of: 'Pad 8' }] });
    expect(printMemory(await recall())).toBe('- them: Likes reverb short and dark');
    // The same again is nothing new.
    expect(await remember({ changes: [{ about: 'them', note: 'Likes reverb short and dark' }] })).toMatchObject({ ok: true, learnt: [] });
});

it('takes all changes or none, and says what is there when there is no room', async () => {
    await remember({ changes: Array.from({ length: 6 }, (_, i) => ({ about: 'them', note: `${i} ${'x'.repeat(220)}` })) });
    const full = await remember({ changes: [{ about: 'work', note: 'Would fit' }, { about: 'them', note: 'y'.repeat(200) }] });
    expect(full.ok).toBe(false);
    expect(full.text).toContain('- them: 0 x');
    expect(printMemory(await recall())).not.toContain('Would fit');
    expect(await remember({ changes: [{ about: 'them', note: 'z', instead_of: 'x' }] })).toMatchObject({ ok: false });
    expect(await remember({ changes: [{ about: 'them', note: 'z'.repeat(241) }] })).toMatchObject({ ok: false });
    expect(await remember({})).toMatchObject({ ok: false });
});

it('reads what the person wrote by hand', async () => {
    localStorage.setItem('openjammer.memory', '# Mine\nsome words\n## You\n* Plays the kora\n\n## How you work here\n-  Dark stage, no screen\n');
    expect(await recall()).toEqual([{ about: 'them', text: 'Plays the kora' }, { about: 'work', text: 'Dark stage, no screen' }]);
});
