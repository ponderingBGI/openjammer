/**
 * Live values: many `value` lines become one delivery a frame, an output is
 * watched while something shows it, and a face's readout follows.
 */

import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CoreOutputs } from '../../components/Nodes/CoreOutputs';
import { readout } from '../readout';
import { useCoreRuntime } from '../coreRuntime';
import { CoreValueHub, HAND_RESTS_MS, WATCH_RETRIES, WATCH_RETRY_MS } from '../coreValues';
import type { KindPort } from '../protocol';

class FakeSession {
    values = new Map<string, string>();
    asked: string[] = [];
    private listeners = new Set<(ref: string, value: string) => void>();
    on(_event: 'value', listener: (ref: string, value: string) => void) {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }
    /** Outputs whose watch the engine refuses, as one of a node that does not run yet. */
    refuse = new Set<string>();
    async watch(ref: string) {
        this.asked.push(`watch ${ref}`);
        if (this.refuse.has(ref)) return { ok: false, lines: [], reasons: [`there is no node '${ref.split('.')[0]}' that runs`] };
        return { ok: true, lines: [], reasons: [] };
    }
    async unwatch(ref: string) {
        this.asked.push(`unwatch ${ref}`);
        return { ok: true, lines: [], reasons: [] };
    }
    say(ref: string, value: string) {
        this.values.set(ref, value);
        for (const listener of this.listeners) listener(ref, value);
    }
}

/** A frame scheduler driven by hand. */
function frames() {
    const due: Array<() => void> = [];
    return { schedule: (flush: () => void) => void due.push(flush), run: () => { for (const flush of due.splice(0)) flush(); }, pending: () => due.length };
}

const hubOf = (session: FakeSession, schedule: (flush: () => void) => void) =>
    new CoreValueHub(session as unknown as ConstructorParameters<typeof CoreValueHub>[0], schedule);

afterEach(() => {
    vi.useRealTimers();
    cleanup();
    useCoreRuntime.setState({ hub: null });
});

describe('CoreValueHub', () => {
    it('delivers the newest value of each output once a frame, however many lines came', () => {
        const session = new FakeSession();
        const frame = frames();
        const hub = hubOf(session, frame.schedule);
        const seen: Array<string | undefined> = [];
        hub.subscribe('lfo.value', (value) => seen.push(value));
        for (let i = 0; i < 50; i++) session.say('lfo.value', String(i));
        session.say('other.value', '1');
        expect(frame.pending()).toBe(1);
        frame.run();
        expect(seen).toEqual(['49']);
        expect(hub.stats).toMatchObject({ lines: 51, flushes: 1, delivered: 1 });
    });

    it('gives what a hand does line by line to who heeds it, with no picture drawn', () => {
        vi.useFakeTimers();
        const session = new FakeSession();
        const frame = frames();
        const hub = hubOf(session, frame.schedule);
        const seen: Array<string | undefined> = [];
        const off = hub.heed('keys.f1', (value) => seen.push(value));
        for (const value of ['0.1', '0.2', '0.3']) session.say('keys.f1', value);
        expect(seen).toEqual(['0.1', '0.2', '0.3']);
        frame.run();
        expect(seen).toHaveLength(3);
        // On the screen: the hand's own places, and the engine's word where it is another once it rests.
        hub.turned('keys.f1', 0.5);
        session.say('keys.f1', '0.4');
        expect(seen.slice(3)).toEqual(['0.5']);
        vi.advanceTimersByTime(HAND_RESTS_MS);
        expect(seen.slice(3)).toEqual(['0.5', '0.4']);
        off();
        session.say('keys.f1', '0.6');
        expect(seen).toHaveLength(5);
        frame.run();
        expect(session.asked).toEqual(['watch keys.f1', 'unwatch keys.f1']);
    });

    it('keeps where a hand has an output while older words of the engine come in, until the hand rests', () => {
        vi.useFakeTimers();
        const session = new FakeSession();
        const frame = frames();
        const hub = hubOf(session, frame.schedule);
        const seen: Array<string | undefined> = [];
        session.say('keys.f1', '0.5');
        hub.subscribe('keys.f1', (value) => seen.push(value));
        hub.turned('keys.f1', 0.54);
        hub.turned('keys.f1', 0.58);
        session.say('keys.f1', '0.54');
        frame.run();
        expect(hub.get('keys.f1')).toBe('0.58');
        session.say('keys.f1', '0.58');
        vi.advanceTimersByTime(HAND_RESTS_MS);
        frame.run();
        expect(seen).toEqual(['0.54', '0.58']);
        // It went somewhere else meanwhile: said once the hand rests.
        hub.turned('keys.f1', 0.7);
        session.say('keys.f1', '0.9');
        vi.advanceTimersByTime(HAND_RESTS_MS);
        frame.run();
        expect([seen.at(-1), hub.get('keys.f1')]).toEqual(['0.9', '0.9']);
        // As long as its edit is on its way, and until the engine's word on that is there.
        let going = true;
        hub.turned('keys.f1', 0.2, () => going);
        vi.advanceTimersByTime(3 * HAND_RESTS_MS);
        going = false;
        vi.advanceTimersByTime(HAND_RESTS_MS);
        expect(hub.get('keys.f1')).toBe('0.2');
        vi.advanceTimersByTime(HAND_RESTS_MS);
        expect(hub.get('keys.f1')).toBe('0.9');
    });

    it('asks again for a watch the engine refused while something still listens, until it is taken', async () => {
        vi.useFakeTimers();
        const session = new FakeSession();
        const frame = frames();
        const hub = hubOf(session, frame.schedule);
        // The transport is in the patch, and runs from the engine's next block.
        session.refuse.add('transport.bar_number');
        const seen: Array<string | undefined> = [];
        hub.subscribe('transport.bar_number', (value) => seen.push(value));
        await vi.advanceTimersByTimeAsync(0);
        expect(session.asked).toEqual(['watch transport.bar_number']);
        await vi.advanceTimersByTimeAsync(WATCH_RETRY_MS);
        expect(session.asked).toEqual(['watch transport.bar_number', 'watch transport.bar_number']);
        session.refuse.clear();
        // The next wait is twice as long; then it is taken, and asked no more.
        await vi.advanceTimersByTimeAsync(WATCH_RETRY_MS * 2);
        expect(session.asked).toHaveLength(3);
        await vi.advanceTimersByTimeAsync(WATCH_RETRY_MS * 100);
        expect(session.asked).toHaveLength(3);
        session.say('transport.bar_number', '2');
        frame.run();
        expect(seen).toEqual(['2']);
    });

    it('stops asking for a refused watch once nothing listens, and after a few tries', async () => {
        vi.useFakeTimers();
        const session = new FakeSession();
        const frame = frames();
        const hub = hubOf(session, frame.schedule);
        session.refuse.add('gone.value');
        session.refuse.add('never.value');
        const off = hub.subscribe('gone.value', () => {});
        hub.subscribe('never.value', () => {});
        await vi.advanceTimersByTimeAsync(0);
        off();
        frame.run();
        await vi.advanceTimersByTimeAsync(WATCH_RETRY_MS * 2 ** (WATCH_RETRIES + 2));
        // The one let go: asked once, then let go. The one refused for good: asked once and WATCH_RETRIES times more.
        expect(session.asked.filter((line) => line === 'watch gone.value')).toHaveLength(1);
        expect(session.asked.filter((line) => line === 'watch never.value')).toHaveLength(1 + WATCH_RETRIES);
        hub.detach();
    });

    it('asks nothing again once detached', async () => {
        vi.useFakeTimers();
        const session = new FakeSession();
        const hub = hubOf(session, frames().schedule);
        session.refuse.add('lfo.value');
        hub.subscribe('lfo.value', () => {});
        await vi.advanceTimersByTimeAsync(0);
        hub.detach();
        await vi.advanceTimersByTimeAsync(WATCH_RETRY_MS * 2 ** WATCH_RETRIES);
        expect(session.asked).toEqual(['watch lfo.value']);
    });

    it('watches an output once while anything shows it, and lets it go a frame after the last', () => {
        const session = new FakeSession();
        const frame = frames();
        const hub = hubOf(session, frame.schedule);
        const a = hub.subscribe('env.level', () => {});
        const b = hub.subscribe('env.level', () => {});
        a();
        b();
        // Shown again in the same frame (a face remounting): the watch stays.
        const c = hub.subscribe('env.level', () => {});
        frame.run();
        expect(session.asked).toEqual(['watch env.level']);
        c();
        frame.run();
        expect(session.asked).toEqual(['watch env.level', 'unwatch env.level']);
    });
});

describe('CoreOutputs', () => {
    const ports: KindPort[] = [
        { name: 'value', flow: 'value', type: 'number' },
        { name: 'text', flow: 'value', type: 'text' },
        { name: 'audio', flow: 'stream', type: 'audio' },
    ];

    it('shows each value output as it is now, and nothing for a stream', () => {
        const session = new FakeSession();
        const frame = frames();
        useCoreRuntime.setState({ hub: hubOf(session, frame.schedule) });
        render(<CoreOutputs nodeId="lfo" outputs={ports} />);
        expect(screen.getByLabelText('lfo value').textContent).toBe('–');
        expect(screen.queryByText('audio')).toBeNull();
        act(() => {
            session.say('lfo.value', '0.123456');
            session.say('lfo.text', '"hi there"');
            frame.run();
        });
        expect(screen.getByLabelText('lfo value').textContent).toBe('0.12');
        expect(screen.getByLabelText('lfo text').textContent).toBe('hi there');
        expect(session.asked).toEqual(['watch lfo.value', 'watch lfo.text']);
        // A text with nothing in it has no row.
        act(() => {
            session.say('lfo.text', '""');
            frame.run();
        });
        expect(screen.queryByLabelText('lfo text')).toBeNull();
    });

    it('says what is missing in a sentence, only while nothing is made, and never how far a job is', () => {
        const session = new FakeSession();
        const frame = frames();
        useCoreRuntime.setState({ hub: hubOf(session, frame.schedule) });
        const job: KindPort[] = [
            { name: 'mask', flow: 'value', type: 'model.mask' },
            { name: 'said', flow: 'value', type: 'text' },
            ...['busy', 'progress'].map((name): KindPort => ({ name, flow: 'value', type: 'number' })),
        ];
        render(<CoreOutputs nodeId="m" outputs={job} />);
        const say = (made: string, said: string) => act(() => {
            session.say('m.mask', made);
            session.say('m.said', said);
            frame.run();
        });
        say('picture 0x0', '"connect a picture"');
        expect(screen.getByText('Connect a picture')).toBeTruthy();
        expect(document.body.textContent).not.toMatch(/busy|progress/i);
        say('picture 64x64', '"64 by 64"');
        expect(screen.queryByLabelText('m said')).toBeNull();
    });

    it('reads numbers the way a person does', () => {
        const number = ports[0]!;
        expect(readout(number, '1234.5678')).toBe('1235');
        expect(readout(number, '0.0001')).toBe('0');
        expect(readout({ ...number, unit: 's' }, '2.345')).toBe('2.35 s');
        expect(readout({ ...number, choices: ['off', 'on'] }, '1')).toBe('On');
        expect(readout(number, undefined)).toBe('–');
        // A recorder's take is bytes: its size is what shows.
        const take = { name: 'take', flow: 'value', type: 'bytes' } as const;
        expect(readout(take, 'bytes 235244 bytes')).toBe('229.7 KiB');
        expect(readout(take, 'bytes 0 bytes')).toBe('empty');
    });
});
