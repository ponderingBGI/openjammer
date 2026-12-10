/**
 * Gathering a report's facts: the OS from a user agent, the plugins found,
 * and the patch's shape with the person's own kinds counted, not named.
 */

import { describe, expect, it } from 'vitest';
import type { CoreSession } from '../../core/CoreSession';
import type { Kind } from '../../core/protocol';
import { corePatchShape, installedPlugins, osFromAgent } from '../reportGather';

const kind = (id: string, more: Partial<Kind> = {}): Kind => ({ id, dir: null, in: [], out: [], ...more });

describe('report gathering', () => {
    it('names the OS a user agent gives', () => {
        expect(osFromAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'Win32')).toBe('Windows (NT 10.0)');
        expect(osFromAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 'MacIntel')).toBe('macOS 10.15.7');
        expect(osFromAgent('Mozilla/5.0 (X11; Linux x86_64)', 'Linux x86_64')).toBe('Linux');
        expect(osFromAgent('Something', 'Plan9')).toBe('Plan9');
    });

    it('lists the plugins found by name, a missing one marked', () => {
        const kinds = new Map([
            ['b', kind('b', { plugin: { format: 'vst3', id: 'b', name: 'Beta', vendor: 'V', instrument: false, installed: false } })],
            ['a', kind('a', { plugin: { format: 'clap', id: 'a', name: 'Alpha', vendor: 'V', instrument: true, installed: true } })],
            ['osc.sine', kind('osc.sine', { shipped: true })],
        ]);
        expect(installedPlugins(kinds)).toEqual([
            { name: 'Alpha', vendor: 'V', format: 'clap', installed: true },
            { name: 'Beta', vendor: 'V', format: 'vst3', installed: false },
        ]);
    });

    it('counts the patch, and never names a kind of the person’s own', () => {
        const session = {
            kinds: new Map([['osc.sine', kind('osc.sine', { shipped: true })], ['my.secret.chorus', kind('my.secret.chorus')]]),
            patch: {
                nodes: new Map([
                    ['a', { kind: 'osc.sine', sets: new Map([['freq', '440']]) }],
                    ['b', { kind: 'osc.sine', sets: new Map() }],
                    ['c', { kind: 'my.secret.chorus', sets: new Map() }],
                ]),
                wires: new Map([['b.in', 'a.out']]),
            },
        } as unknown as CoreSession;
        const shape = corePatchShape(session);
        expect(shape).toEqual({ nodes: 3, wires: 1, used: [['osc.sine', 2]], ownNodes: 1, ownKinds: 1 });
        expect(JSON.stringify(shape)).not.toContain('secret');
        expect(JSON.stringify(shape)).not.toContain('440');
    });
});
