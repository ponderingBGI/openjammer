/**
 * The numbers an old song's lanes go by. What each type becomes as a whole is
 * held by `core/__tests__/importOldEveryType.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import { nodeDefinitions } from '../registry';
import { OLD_NODE_TYPES, oldNodeParams, oldNodeType } from '../oldNodeTypes';

const names = (type: string, data?: Record<string, unknown>) => oldNodeParams(type, data).map((param) => `${param.id} ${param.name}`);

describe('the old node types', () => {
    it('are thirty, and hold every card still drawn', () => {
        expect(Object.keys(OLD_NODE_TYPES)).toHaveLength(30);
        for (const type of Object.keys(nodeDefinitions)) expect(OLD_NODE_TYPES).toHaveProperty(type);
    });

    it('number a looper as the old engine did, not by the order of its settings', () => {
        // By that order the playhead landed on the wet level, and a loop came back silent.
        expect(names('looper')).toEqual(['0 duration', '1 wet', '2 dry']);
        expect(oldNodeParams('looper', undefined).map((param) => param.default)).toEqual([10, 1, 1]);
    });

    it('keep a multiplier at nothing or above, with no ceiling to speak of', () => {
        expect(oldNodeParams('multiplier', undefined)).toEqual([{ id: 0, name: 'factor', min: 0, max: 1_000_000, default: 1 }]);
    });

    it('number an effect by what it was, a distortion unless it says', () => {
        expect(names('effect')).toEqual(['0 amount', '1 level']);
        expect(names('effect', { effectType: 'something' })).toEqual(['0 amount', '1 level']);
        expect(names('effect', { effectType: 'delay' })).toEqual(['0 time', '1 feedback', '2 mix']);
    });

    it('number the parameters of each type from nought, each default within its range', () => {
        for (const type of Object.keys(OLD_NODE_TYPES)) {
            oldNodeParams(type, undefined).forEach((param, at) => {
                expect(param.id, `${type}.${param.name}`).toBe(at);
                expect(param.default).toBeGreaterThanOrEqual(param.min);
                expect(param.default).toBeLessThanOrEqual(param.max);
            });
        }
    });

    it('know nothing of a type the old app did not have', () => {
        for (const type of ['future-node', 'constructor', 'toString']) {
            expect(oldNodeType(type)).toBeUndefined();
            expect(oldNodeParams(type, undefined)).toEqual([]);
        }
    });
});
