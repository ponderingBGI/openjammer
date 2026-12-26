import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { useCoreRuntime } from '../coreRuntime';
import type { CoreValueHub } from '../coreValues';
import { hearSeen, SightContext, whileSeen, type Sight } from '../inSight';
import { useSeenValue } from '../useCoreValue';

/** A sight that is turned by hand. */
function sightOf(seen: boolean): Sight & { turn: (seen: boolean) => void } {
    const told = new Set<() => void>();
    const sight = { seen, subscribe: (changed: () => void) => { told.add(changed); return () => void told.delete(changed); }, turn: (next: boolean) => { sight.seen = next; for (const tell of [...told]) tell(); } };
    return sight;
}

/** A hub that forgets an output nobody listens to, as the engine's does. `kept`: a cable follows it all the time. */
function hubOf(kept = false) {
    const values = new Map<string, string>();
    const who = new Set<(said: string | undefined) => void>();
    return {
        get: (ref: string) => values.get(ref),
        subscribe: (ref: string, listener: (said: string | undefined) => void) => {
            who.add(listener);
            return () => { who.delete(listener); if (!who.size && !kept) values.delete(ref); };
        },
        say: (ref: string, value: string) => { values.set(ref, value); for (const tell of [...who]) tell(value); },
        heardBy: () => who.size,
    };
}

afterEach(() => {
    cleanup();
    act(() => { useCoreRuntime.setState({ hub: null }); });
});

it('runs a thing only while it is seen', () => {
    const sight = sightOf(false);
    const said: string[] = [];
    const end = whileSeen(sight, () => { said.push('begins'); return () => { said.push('ends'); }; });
    expect(said).toEqual([]);
    sight.turn(true);
    sight.turn(false);
    sight.turn(true);
    end();
    sight.turn(false);
    sight.turn(true);
    expect(said).toEqual(['begins', 'ends', 'begins', 'ends']);
});

it('tells at once what an output holds that something else followed meanwhile', () => {
    const sight = sightOf(true);
    const hub = hubOf(true);
    const heard: (string | undefined)[] = [];
    hearSeen(hub, sight, 'eq.audio', (said) => { heard.push(said); });
    hub.say('eq.audio', '1');
    sight.turn(false);
    hub.say('eq.audio', '2');
    expect(heard).toEqual(['1']);
    sight.turn(true);
    expect(heard).toEqual(['1', '2']);
});

it('leaves a dial where it was seen last, and asks for nothing until it is seen again', () => {
    const sight = sightOf(true);
    const hub = hubOf();
    act(() => { useCoreRuntime.setState({ hub: hub as unknown as CoreValueHub }); });
    const Dial = ({ of }: { of: string }) => <output>{useSeenValue(of) ?? 'nothing'}</output>;
    const show = (of: string) => <SightContext value={sight}><Dial of={of} /></SightContext>;
    const { rerender } = render(show('lfo.out'));
    const reads = () => screen.getByRole('status').textContent;
    act(() => hub.say('lfo.out', '0.4'));
    act(() => sight.turn(false));
    expect(hub.heardBy()).toBe(0);
    rerender(show('lfo.out'));
    expect(reads()).toBe('0.4');
    act(() => sight.turn(true));
    expect(reads()).toBe('0.4');
    act(() => hub.say('lfo.out', '0.7'));
    expect(reads()).toBe('0.7');
    // Another output begins anew.
    rerender(show('env.out'));
    expect(reads()).toBe('nothing');
});
