import { describe, expect, it } from 'vitest';
import { nodeDefinitions } from '../registry';
import { manifestFor } from '../manifest';
import type { NodeType } from '../types';

describe('the manifest of a card', () => {
    it('is made from the definition of its type, and says how it is drawn', () => {
        for (const [type, def] of Object.entries(nodeDefinitions)) {
            expect(def.type).toBe(type as NodeType);
            expect(manifestFor(def.type)).toEqual({ id: `builtin.${type}`, name: def.name, ui: def.ui, params: def.params ?? [] });
        }
    });

    it('gives Pan and Width, which have no face of their own, the one dial they are', () => {
        expect(manifestFor('pan')).toMatchObject({ ui: 'auto', params: [{ id: 0, name: 'pan', min: -1, max: 1, default: 0 }] });
        expect(manifestFor('width')).toMatchObject({ ui: 'auto', params: [{ id: 0, name: 'width', min: 0, max: 2, default: 1 }] });
    });

    it('is Unknown, with nothing to turn, for a type nobody knows', () => {
        for (const type of ['stale-node-type', 'constructor']) expect(manifestFor(type as NodeType)).toMatchObject({ name: 'Unknown', params: [] });
    });
});
