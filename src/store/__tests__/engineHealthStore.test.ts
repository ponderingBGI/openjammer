/** The engine health store: one state, and no churn when it is said again. */

import { describe, it, expect, beforeEach } from 'vitest';
import { useEngineHealthStore } from '../engineHealthStore';

beforeEach(() => {
    // Reset to the cold-start truth between cases.
    useEngineHealthStore.setState({ health: 'IDLE', reason: '' });
});

describe('setHealth is idempotent (no churn during a fault storm)', () => {
    it('a repeated identical transition does not re-render subscribers', () => {
        useEngineHealthStore.getState().setHealth('DEGRADED', 'same');
        let calls = 0;
        const unsub = useEngineHealthStore.subscribe(() => {
            calls += 1;
        });
        useEngineHealthStore.getState().setHealth('DEGRADED', 'same'); // no-op
        expect(calls).toBe(0);
        useEngineHealthStore.getState().setHealth('DEGRADED', 'changed reason'); // real change
        expect(calls).toBe(1);
        unsub();
    });
});
