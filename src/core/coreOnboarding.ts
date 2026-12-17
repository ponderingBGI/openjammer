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

/**
 * The binding once the session is live and the served patch has been read
 * (its first snapshot is in), or null when that does not happen in time.
 * `live` alone comes before the patch is answered, when the session still
 * holds an empty document.
 */
export function liveBinding(ms = ENGINE_WAIT_MS): Promise<CoreGraphBinding | null> {
    const ready = (state: ReturnType<typeof useCoreRuntime.getState>) =>
        (state.binding && state.status === 'live' && state.binding.session.hasSnapshot ? state.binding : null);
    return new Promise((resolve) => {
        let done = false;
        const offs: Array<() => void> = [];
        const finish = (binding: CoreGraphBinding | null) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            for (const off of offs) off();
            if (binding) void binding.idle().then(() => resolve(binding));
            else resolve(null);
        };
        const check = () => {
            const binding = ready(useCoreRuntime.getState());
            if (binding) finish(binding);
            else watchSession();
        };
        let watched: CoreGraphBinding | null = null;
        // The runtime store does not change when the snapshot comes: hear the session say it.
        const watchSession = () => {
            const binding = useCoreRuntime.getState().binding;
            if (!binding || binding === watched) return;
            watched = binding;
            offs.push(binding.session.on('loaded', check));
        };
        const timer = setTimeout(() => finish(null), ms);
        offs.push(useCoreRuntime.subscribe(check));
        check();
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

/** What became of adding the first run's rig. */
export type FirstRig =
    | { added: ImportReport }
    | { failed: string }
    /** On a retry: the patch is no longer empty, so nothing was added again. */
    | { notEmpty: true };

/**
 * Add the first run's rig, saying why when it could not be. A retry adds it
 * only to a patch that is still empty, so a rig that came in part of the way
 * (the engine went away mid-import) is never added twice.
 */
export async function addFirstRig(goal: RigGoal, persona: Persona, retry = false): Promise<FirstRig> {
    try {
        if (retry) {
            const binding = await liveBinding(10_000);
            if (!binding) return { failed: 'the engine is not connected' };
            if (!patchIsEmpty(binding)) return { notEmpty: true };
        }
        const report = await installRigOnCore(goal, persona);
        return report ? { added: report } : { failed: 'the engine did not answer in two minutes' };
    } catch (err) {
        return { failed: err instanceof Error ? err.message : String(err) };
    }
}
