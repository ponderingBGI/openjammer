import { afterEach, describe, expect, it } from 'vitest';
import { FACE_FIRST, pinParam, pluginFaceParams, unpinParam, useCorePlugins } from '../corePlugins';
import type { Kind } from '../protocol';

const param = (name: string) => ({ name, flow: 'value' as const, type: 'number' as const, default: 0, min: 0, max: 1 });

/** A plugin kind with 40 parameter ports, its sound and its plumbing. */
const kind: Kind = {
    id: 'clap.test.many',
    in: [
        { name: 'audio', flow: 'stream', type: 'audio' },
        ...Array.from({ length: 40 }, (_, i) => param(`level_${i + 1}`)),
        param('ramp'),
        { name: 'more', flow: 'value', type: 'text' },
        { name: 'state', flow: 'value', type: 'bytes' },
    ],
    out: [{ name: 'audio', flow: 'stream', type: 'audio' }],
    plugin: { id: 'test.many', name: 'Test Many', vendor: 'Openjammer', format: 'clap', instrument: false, installed: true },
} as unknown as Kind;

afterEach(() => useCorePlugins.setState({ pinned: {} }));

describe('a plugin node\'s face', () => {
    it('shows its first parameters, never its plumbing', () => {
        const face = pluginFaceParams(kind, [], {});
        expect([...face]).toEqual(Array.from({ length: FACE_FIRST }, (_, i) => `level_${i + 1}`));
    });

    it('adds every parameter the patch sets, a wire drives, or a person put there', () => {
        const face = pluginFaceParams(kind, ['level_20', 'ramp', 'state'], { level_30: 'lfo.value' }, ['level_35', 'gone']);
        expect(face.size).toBe(FACE_FIRST + 3);
        expect([...face].slice(FACE_FIRST)).toEqual(['level_20', 'level_30', 'level_35']);
    });

    it('keeps what is pinned per node, once each, until taken off', () => {
        pinParam('m', 'level_12');
        pinParam('m', 'level_12');
        pinParam('m', 'level_13');
        expect(useCorePlugins.getState().pinned).toEqual({ m: ['level_12', 'level_13'] });
        unpinParam('m', 'level_12');
        unpinParam('m', 'level_13');
        expect(useCorePlugins.getState().pinned).toEqual({});
    });
});
