/**
 * The first run on the core: the rig the three questions chose, added to the
 * served patch the way an old project is imported (`rigWorkflow` writes it as
 * the old app's workflow file, `importIntoCore` reads it), so it is one step
 * of undo and anything the core cannot carry (the beat rig's song) is said.
 *
 * Loaded on demand by the onboarding host, so the always-loaded shell does not
 * pull the importer.
 */

import { useCanvasStore } from '../store/canvasStore';
import { useGraphStore } from '../store/graphStore';
import { rigFor } from '../rigs/presets';
import type { Persona, RigGoal } from '../store/onboardingStore';
import { rigWorkflow } from '../rigs/rigWorkflow';
import type { CoreGraphBinding } from './coreGraph';
import { importIntoCore } from './coreImport';
import { useCoreRuntime } from './coreRuntime';
import type { ImportReport } from './importOld';

/** How long the first run waits for the engine before it gives up on the rig. */
const ENGINE_WAIT_MS = 120_000;

/** The binding once the session is live and the patch loaded, or null when it never is. */
export function liveBinding(ms = ENGINE_WAIT_MS): Promise<CoreGraphBinding | null> {
    const ready = (state: ReturnType<typeof useCoreRuntime.getState>) => (state.binding && state.status === 'live' ? state.binding : null);
    const now = ready(useCoreRuntime.getState());
    if (now) return now.idle().then(() => now);
    return new Promise((resolve) => {
        const timer = setTimeout(() => {
            unsubscribe();
            resolve(null);
        }, ms);
        const unsubscribe = useCoreRuntime.subscribe((state) => {
            const binding = ready(state);
            if (!binding) return;
            clearTimeout(timer);
            unsubscribe();
            void binding.idle().then(() => resolve(binding));
        });
    });
}

/** Whether the served patch has nothing in it yet: the only patch a first run adds a rig to. */
export function patchIsEmpty(binding: CoreGraphBinding): boolean {
    return binding.model().patch.nodes.size === 0;
}

/**
 * Add the chosen rig to the served patch, fit the view to it and choose its
 * keyboard, so typing plays it. Resolves to the import's report, or null when
 * the engine never came.
 */
export async function installRigOnCore(goal: RigGoal, persona: Persona): Promise<ImportReport | null> {
    const binding = await liveBinding();
    if (!binding) return null;
    const report = await importIntoCore(binding, rigWorkflow(rigFor(goal, persona)));
    await binding.idle();
    const graph = useGraphStore.getState();
    const bounds = graph.getNodesBounds();
    if (bounds && typeof window !== 'undefined') useCanvasStore.getState().fitToNodes(bounds, window.innerWidth, window.innerHeight);
    const keys = report.carried.find((node) => node.kind === 'keys.in');
    if (keys && graph.nodes.has(keys.id)) graph.selectNode(keys.id);
    return report;
}
