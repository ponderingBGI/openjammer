/** A pad turns the microphones off and on again. */

import { afterEach, expect, it, vi } from 'vitest';
import { keepToday } from '../../steps/look';
import { useAskStore } from '../../store/askStore';
import { useGraphStore } from '../../store/graphStore';
import { songId } from '../coreSongNotes';
import { useCoreRuntime } from '../coreRuntime';
import { attachTooLoud, micIsOn, talksAside, useTooLoud } from '../microphones';
import { CORE_KIND_KEY } from '../nodeKeys';
import { press, pressName } from '../presses';

afterEach(() => { keepToday(null); useGraphStore.setState({ nodes: new Map() }); useCoreRuntime.setState({ binding: null }); useAskStore.setState({ talk: null }); });

const project = (mics: Record<string, number>) => {
    const setInput = vi.fn(async (id: string, _port: string, value: string) => { mics[id] = Number(value); show(); return true; });
    const show = () => useGraphStore.setState({ nodes: new Map(Object.entries(mics).map(([id, mute]) => [id, { id, parentId: id.includes('/') ? id.split('/')[0] : null, data: { [CORE_KIND_KEY]: 'audio.in', mute } } as never])) });
    show();
    useCoreRuntime.setState({ binding: { setInput } as never });
    return mics;
};

it('is all of them with one press, and the one that is meant where the pad says so', () => {
    const mics = project({ voice: 0, guitar: 1 });
    expect(pressName('mic')).toBe('Microphone on or off');
    press('mic', new Map());
    expect([mics, micIsOn()]).toEqual([{ voice: 1, guitar: 1 }, false]);
    press('mic', new Map());
    expect(mics).toEqual({ voice: 0, guitar: 0 });
    press('mic.guitar', new Map());
    expect(mics).toEqual({ voice: 0, guitar: 1 });
    expect([micIsOn('voice'), micIsOn('guitar')]).toEqual([true, false]);
});

it('is those in a group too', () => {
    const mics = project({ voice: 0, 'band/amp': 0 });
    press(`mic.${songId('band/amp')}`, new Map());
    expect(mics).toEqual({ voice: 0, 'band/amp': 1 });
    press('mic', new Map());
    expect([mics, micIsOn()]).toEqual([{ voice: 1, 'band/amp': 1 }, false]);
});

it('is the one there is now, while an earlier moment is looked at', () => {
    const mics = project({ voice: 0 });
    keepToday(useGraphStore.getState());
    useGraphStore.setState({ nodes: new Map() });
    press('mic', new Map());
    expect(mics).toEqual({ voice: 1 });
});

it('is not for the song while somebody talks with the assistant, and is again once they mute themselves', () => {
    expect(talksAside()).toBe(false);
    useAskStore.setState({ talk: { muted: false } as never });
    expect(talksAside()).toBe(true);
    useAskStore.setState({ talk: { muted: true } as never });
    expect(talksAside()).toBe(false);
});

it('says for a while that one is too loud, and stops once it was not again', () => {
    vi.useFakeTimers();
    project({ voice: 0 });
    let say: (peak: string) => void = () => {};
    const off = attachTooLoud({ subscribe: (_ref: string, to: (said: string | undefined) => void) => ((say = to), () => {}) } as never);
    say('0.8');
    expect(useTooLoud.getState().size).toBe(0);
    say('1');
    vi.advanceTimersByTime(4_000);
    say('1.2');
    vi.advanceTimersByTime(4_000);
    expect([...useTooLoud.getState()]).toEqual(['voice']);
    vi.advanceTimersByTime(1_500);
    expect(useTooLoud.getState().size).toBe(0);
    off();
    vi.useRealTimers();
});
