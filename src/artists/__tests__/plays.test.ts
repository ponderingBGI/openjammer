import { beforeEach, expect, it, vi } from 'vitest';

const kept = vi.hoisted(() => new Map<string, unknown>());
vi.mock('idb-keyval', () => ({
    createStore: () => ({}),
    entries: async () => [...kept],
    setMany: async (all: Array<[string, unknown]>) => all.forEach(([key, value]) => kept.set(key, value)),
    update: async (key: string, change: (had: unknown) => unknown) => void kept.set(key, change(kept.get(key))),
}));

import { addPlay, heardSince, loadPlays, sayWho, usePlays, whoIsWho } from '../plays';

const HASH = 'a'.repeat(64);
beforeEach(() => { kept.clear(); usePlays.setState({ plays: new Map(), who: new Map() }); });

it('counts by month, on top of what another tab counted', async () => {
    await addPlay(HASH, 30, 'Lea---Nacht.wav', new Date(2026, 10, 30));
    kept.set(`play:${HASH}`, { file: 'Lea---Nacht.wav', heard: { '2026-11': 90 } });
    await addPlay(HASH, 30, 'Lea---Nacht.wav', new Date(2026, 11, 1));
    await sayWho('Mo/Fog', { artist: 'Mo', title: 'Fog' });
    await addPlay('Mo/Fog', 5, undefined, new Date(2027, 0, 1));
    usePlays.setState({ plays: new Map(), who: new Map() });
    await loadPlays();
    const since = (month: string) => heardSince(usePlays.getState(), month);
    expect(since('2026-12')).toEqual([{ artist: 'Lea', title: 'Nacht', much: 30 }]);
    expect(since('2026')).toEqual([{ artist: 'Lea', title: 'Nacht', much: 120 }]);
    expect(since('').map(({ artist }) => artist)).toEqual(['Lea', 'Mo']);
});

it('learns who made a song from its file, once, and tries again one that is not here', async () => {
    await addPlay(HASH, 30, 'loop.wav');
    expect(heardSince(usePlays.getState(), '')).toEqual([]);
    const read = vi.fn(async (): Promise<Uint8Array | null> => null);
    await whoIsWho(read);
    const words = (text: string) => { const bytes = new TextEncoder().encode(text); return [bytes.length & 255, bytes.length >> 8, 0, 0, ...bytes]; };
    const comments = [...words('x'), 2, 0, 0, 0, ...words('ARTIST=Ben Böhmer'), ...words('TITLE=Breathing')];
    read.mockResolvedValue(Uint8Array.from([...new TextEncoder().encode('fLaC'), 0x84, 0, 0, comments.length, ...comments]));
    await whoIsWho(read);
    await whoIsWho(read);
    expect(read).toHaveBeenCalledTimes(2);
    expect(heardSince(usePlays.getState(), '')).toEqual([{ artist: 'Ben Böhmer', title: 'Breathing', much: 30 }]);
});
