/**
 * How healthy the engine is, as the problem report says it
 * (`utils/reportGather.ts`): one word and a short reason. Nothing sets it now,
 * so a report always says idle; what the engine says of itself is beside it.
 */

import { create } from 'zustand';

/**
 * The tri-state engine health. Ordered loosely by severity for readability;
 * the store does not rank them — callers set the truth they observe.
 */
export type EngineHealth = 'IDLE' | 'LIVE' | 'DEGRADED' | 'DEAD';

interface EngineHealthState {
    /** Current tri-state health. Starts `IDLE` (never an alarm). */
    health: EngineHealth;
    /** A short, human-readable reason for the current state. Empty while `IDLE`. */
    reason: string;
    /**
     * Set the current health + a short reason. The single transition entry point
     * so every state change is one call (and trivially traceable). Idempotent:
     * setting the same state with the same reason is a no-op (no needless
     * re-render / subscriber churn during a fault storm).
     */
    setHealth: (health: EngineHealth, reason?: string) => void;
}

export const useEngineHealthStore = create<EngineHealthState>((set, get) => ({
    health: 'IDLE',
    reason: '',
    setHealth: (health, reason = '') => {
        const cur = get();
        if (cur.health === health && cur.reason === reason) return;
        set({ health, reason });
    },
}));
