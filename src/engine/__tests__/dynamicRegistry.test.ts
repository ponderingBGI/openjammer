/**
 * Dynamic Plugin Registry (M5).
 *
 * The open id space: register, get and unregister. `registry.resolveNodeDefinition`
 * reads from it.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import type { NodeDefinition } from '../types';
import {
    registerDynamicPlugin,
    unregisterDynamicPlugin,
    getDynamicPlugin,
    _resetDynamicRegistryForTests,
} from '../dynamicRegistry';

function fakeDef(name: string): NodeDefinition {
    return {
        type: 'effect',
        category: 'effects',
        name,
        description: `${name} (dynamic)`,
        ui: 'auto',
        defaultPorts: [],
        defaultData: {},
        canEnter: false,
    };
}

describe('dynamicRegistry', () => {
    beforeEach(() => {
        _resetDynamicRegistryForTests();
    });

    it('registers and gets an open id', () => {
        expect(getDynamicPlugin('ai.dsp.abc')).toBeUndefined();

        registerDynamicPlugin('ai.dsp.abc', fakeDef('Tape Echo'));

        expect(getDynamicPlugin('ai.dsp.abc')?.name).toBe('Tape Echo');
    });

    it('returns an unregister that removes the entry', () => {
        const unregister = registerDynamicPlugin('ai.dsp.abc', fakeDef('Echo'));
        expect(getDynamicPlugin('ai.dsp.abc')).toBeDefined();

        unregister();
        expect(getDynamicPlugin('ai.dsp.abc')).toBeUndefined();
    });

    it('unregisterDynamicPlugin removes by id (no-op if absent)', () => {
        registerDynamicPlugin('ai.dsp.x', fakeDef('X'));
        unregisterDynamicPlugin('ai.dsp.x');
        expect(getDynamicPlugin('ai.dsp.x')).toBeUndefined();
        // No-op for an unknown id — must not throw.
        expect(() => unregisterDynamicPlugin('ai.dsp.unknown')).not.toThrow();
    });

    it('re-registering the same id replaces the prior def (idempotent)', () => {
        registerDynamicPlugin('ai.dsp.abc', fakeDef('Old'));
        registerDynamicPlugin('ai.dsp.abc', fakeDef('New'));
        expect(getDynamicPlugin('ai.dsp.abc')?.name).toBe('New');
    });
});
