/**
 * The device row and the controls of a `midi.in` on the core: an input is
 * found by the number the engine gave it, not by its place in the list, and
 * taking a control out while it waits for the device ends the wait too.
 */

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ControllerPanel } from '../CoreControllerPanel';
import { useCoreRuntime } from '../../../core/coreRuntime';
import { useMIDIStore } from '../../../store/midiStore';
import type { GraphNode } from '../../../engine/types';
import type { MIDIDeviceInfo } from '../../../midi/types';

const input = (name: string, number: number): [string, MIDIDeviceInfo] => [name, { id: name, name, manufacturer: '', state: 'connected', type: 'input', number }];
const node = (data: Record<string, unknown>) => ({ id: 'm', type: 'core', position: { x: 0, y: 0 }, data }) as unknown as GraphNode;

let bindControl: ReturnType<typeof vi.fn>;
let setInput: ReturnType<typeof vi.fn>;

beforeEach(() => {
    bindControl = vi.fn(async () => true);
    setInput = vi.fn(async () => true);
    const binding = { session: { on: () => () => undefined }, bindControl, setInput };
    useCoreRuntime.setState({ binding: binding as never, hub: null });
});

afterEach(() => {
    cleanup();
    useCoreRuntime.setState({ binding: null, hub: null });
    useMIDIStore.setState({ inputs: new Map() });
});

describe('ControllerPanel', () => {
    it('finds an input by the number the engine gave it', () => {
        // Input 1 could not be opened, so the list starts at 2.
        useMIDIStore.setState({ inputs: new Map([input('Keys', 2), input('Pads', 3)]) });
        render(<ControllerPanel node={node({ device: 2 })} />);
        expect(screen.getByText('hears Keys')).toBeTruthy();
        expect(screen.queryByText('hears Pads')).toBeNull();
    });

    it('says an input whose number is not listed is not plugged in', () => {
        useMIDIStore.setState({ inputs: new Map([input('Keys', 2)]) });
        render(<ControllerPanel node={node({ device: 1 })} />);
        expect(screen.getByText('not plugged in')).toBeTruthy();
    });

    it('ends the wait when a waiting control that is not mapped is taken out', () => {
        const { container } = render(<ControllerPanel node={node({})} />);
        const knob = container.querySelector('[data-core-control="k1"]')!;
        fireEvent.click(knob);
        expect(bindControl).toHaveBeenLastCalledWith('m.k1');
        expect(knob.getAttribute('aria-pressed')).toBe('true');
        fireEvent.click(knob, { altKey: true });
        expect(bindControl).toHaveBeenLastCalledWith('m.k1', false);
        expect(knob.getAttribute('aria-pressed')).toBe('false');
        expect(setInput).not.toHaveBeenCalled();
    });
});
