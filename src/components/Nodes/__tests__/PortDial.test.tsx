import { Knob, NodeFold, NodeRestContext } from '@openjammer/oj-ui';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useCoreRuntime } from '../../../core/coreRuntime';
import { CoreValueHub } from '../../../core/coreValues';
import { SightContext, type Sight } from '../../../core/inSight';
import { PortDial } from '../PortDial';

let said = new Map<string, string>();
let watched = new Set<string>();
let tell: (ref: string) => void = () => {};
const says = (value: string) => act(() => {
    said.set('lfo.value', value);
    tell('lfo.value');
});

beforeEach(() => {
    [said, watched] = [new Map([['lfo.value', '20']]), new Set()];
    const hub = new CoreValueHub({
        values: said,
        on: (_: string, hear: (ref: string) => void) => { tell = hear; return () => {}; },
        watch: async (ref: string) => { watched.add(ref); return { ok: true, lines: [] }; },
        unwatch: async (ref: string) => { watched.delete(ref); return { ok: true, lines: [] }; },
    } as never, (flush) => flush());
    useCoreRuntime.setState({ hub, binding: null });
});
afterEach(() => {
    cleanup();
    useCoreRuntime.setState({ hub: null, binding: null });
});

const now = () => Number(screen.getByRole('slider', { hidden: true }).getAttribute('aria-valuenow'));
const card = (open: boolean, sight?: Sight) => {
    const dial = <NodeRestContext value={{ open }}>
        <NodeFold>
            <PortDial node="lp" port="cutoff" from="lfo.value" value={50} imperative>
                {({ live, driven, value }) => <Knob label="Cutoff" min={0} max={100} value={value} live={live} driven={driven} onChange={() => {}} />}
            </PortDial>
        </NodeFold>
    </NodeRestContext>;
    return sight ? <SightContext value={sight}>{dial}</SightContext> : dial;
};

describe('a dial a cable turns', () => {
    it('shows what the cable brings as soon as its card is unfolded', () => {
        const { rerender } = render(card(false));
        expect(watched.size).toBe(0);
        says('70');
        rerender(card(true));
        expect(now()).toBe(70);
        says('80');
        expect(now()).toBe(80);
        // Folded and unfolded again with nothing new said in between.
        rerender(card(false));
        rerender(card(true));
        expect(now()).toBe(80);
    });

    it('shows it as soon as its card comes into sight', () => {
        const told = new Set<() => void>();
        const sight = { seen: false, subscribe: (changed: () => void) => { told.add(changed); return () => { told.delete(changed); }; } };
        render(card(true, sight));
        says('70');
        expect(watched.size).toBe(0);
        act(() => {
            sight.seen = true;
            for (const changed of told) changed();
        });
        expect(now()).toBe(70);
    });
});
