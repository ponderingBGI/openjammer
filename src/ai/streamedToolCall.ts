/**
 * One streamed agent tool call against the live graph.
 *
 * Its own module so the agent's tools load with the first turn
 * (`store/agentSessionStore.ts` imports it on demand), not with the first paint.
 */

import type { AgentToolCall } from './types';
import { applyToolCall } from './tools';
import { createGraphStoreApi } from './graphAdapter';
import { createPlanEnv } from './planAdapter';
import { createEnvPort } from './envAdapter';
import { createArrangementPort } from './arrangementAdapter';
import type { ActionChip } from '../store/agentSessionStore';

export { coreBinding, runCoreTool } from './coreTools';

/**
 * Apply one streamed tool call against the live graph and return its action chip.
 *
 * The mutation flows through the SAME reversible graph-store verbs the UI uses
 * (via {@link applyToolCall}), so it is recorded in the graph's undo history —
 * plain Ctrl+Z reverts it. We don't keep our own undo log anymore (no Reject).
 */
export function applyStreamedToolCall(call: AgentToolCall): ActionChip {
    try {
        const store = createGraphStoreApi();
        const result = applyToolCall(
            call,
            store,
            createPlanEnv(),
            createEnvPort(),
            createArrangementPort(),
        );
        return { name: call.name, summary: result.summary, ok: result.ok };
    } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
            name: call.name,
            summary: `Ignored ${call.name}: ${message}`,
            ok: false,
        };
    }
}
