/** Whose step it is that a plugin tells: the sound's it was asked for, or a hand's in its window. */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { useHistoryStore, type HistoryEntry } from '../../store/historyStore';
import type { CoreSession, CoreSessionEvents } from '../CoreSession';
import type { CoreGraphBinding } from '../coreGraph';
import { attachPluginEdits } from '../pluginEdits';
import * as pluginSounds from '../pluginSounds';
import { emptyDoc } from '../protocol';

const PAD = { sound: { name: 'Pad', file: '', key: 'pad' }, adds: true };

function told(adds: boolean) {
    const heard = new Map<string, (...args: never[]) => void>();
    const patch = emptyDoc();
    patch.nodes.set('synth', { id: 'synth', kind: 'clap.synth', sets: new Map() } as never);
    const session = { patch, on: (what: string, act: (...args: never[]) => void) => (heard.set(what, act), () => {}) } as unknown as CoreSession;
    const binding = {
        recordPluginStep: vi.fn((): HistoryEntry => {
            const entry: HistoryEntry = { verbs: [], inverse: [], label: '', scope: 'graph' };
            useHistoryStore.setState(({ entries }) => ({ entries: [...entries, entry], cursor: entries.length + 1 }));
            return entry;
        }),
        takeBack: vi.fn(),
        changedByPlugin: vi.fn(),
        pluginStateNamed: vi.fn(),
        rename: vi.fn(),
    };
    vi.spyOn(pluginSounds, 'takeAsked').mockReturnValue({ ...PAD, adds });
    attachPluginEdits(session, binding as unknown as CoreGraphBinding);
    const say = <E extends keyof CoreSessionEvents>(what: E, ...args: Parameters<CoreSessionEvents[E]>) => heard.get(what)!(...(args as never[]));
    const step = (more: boolean, undo: string) => {
        say('step', 'synth', 1, { more, owes: true, bare: [] });
        say('edited', 'synth', undo);
    };
    return { binding, say, step };
}

describe('what a plugin tells of itself', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        useHistoryStore.getState().clear();
    });

    it('is part of what put its card there for a sound, and a knob turned right after is not', () => {
        const { binding, say, step } = told(true);
        say('sounded', 'synth', '', 'pad');
        step(false, 'unset synth.state');
        step(true, 'unset synth.cutoff');
        expect(binding.changedByPlugin).toHaveBeenCalledTimes(2);
        expect(binding.recordPluginStep).not.toHaveBeenCalled();
        step(false, 'set synth.cutoff 0.5');
        expect(binding.recordPluginStep).toHaveBeenCalledTimes(1);
    });

    it('goes back when the step it belongs to was taken back before it came', () => {
        const { binding, say, step } = told(false);
        say('sounded', 'synth', '', 'pad');
        step(false, 'unset synth.state');
        useHistoryStore.setState({ cursor: 0 });
        say('op', { op: 'unset', ref: 'synth.state' } as never, 'unset synth.state', true);
        step(true, 'unset synth.cutoff');
        expect(binding.takeBack).toHaveBeenCalledWith(['unset synth.cutoff']);
        expect(binding.recordPluginStep).toHaveBeenCalledTimes(1);
    });
});
