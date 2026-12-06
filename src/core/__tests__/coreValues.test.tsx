/**
 * Live values: many `value` lines become one delivery a frame, an output is
 * watched while something shows it, and a face's readout follows.
 */

import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { CoreOutputs } from '../../components/Nodes/CoreOutputs';
import { readout } from '../readout';
import { useCoreRuntime } from '../coreRuntime';
import { CoreValueHub } from '../coreValues';
import type { KindPort } from '../protocol';

class FakeSession {
    values = new Map<string, string>();
    asked: string[] = [];
    private listeners = new Set<(ref: string, value: string) => void>();
    on(_event: 'value', listener: (ref: string, value: string) => void) {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }
    async watch(ref: string) {
        this.asked.push(`watch ${ref}`);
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
        expect(screen.getByLabelText('lfo value').textContent).toBe('0.123');
        expect(screen.getByLabelText('lfo text').textContent).toBe('hi there');
        expect(session.asked).toEqual(['watch lfo.value', 'watch lfo.text']);
    });

    it('reads numbers the way a person does', () => {
        const number = ports[0]!;
        expect(readout(number, '1234.5678')).toBe('1230');
        expect(readout(number, '0.0001')).toBe('1.00e-4');
        expect(readout(number, undefined)).toBe('–');
        // A recorder's take is bytes: its size is what shows.
        const take = { name: 'take', flow: 'value', type: 'bytes' } as const;
        expect(readout(take, 'bytes 235244 bytes')).toBe('229.7 KiB');
        expect(readout(take, 'bytes 0 bytes')).toBe('empty');
    });
});
