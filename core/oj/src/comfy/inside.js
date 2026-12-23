/*
 * Runs in ComfyUI's page when Openjammer shows it (`gate.rs`): opens the
 * workflow Openjammer names, and says whether it has changes to save.
 *
 * It uses what ComfyUI gives its own extensions (`app`, and its workflow
 * store and commands) and changes nothing there. Where a ComfyUI is too old
 * for one of them, its page simply shows as it is.
 */
(() => {
    if (window.parent === window) return;
    const say = (said) => window.parent.postMessage({ openjammer: true, ...said }, '*');
    const app = () => window.comfyAPI?.app?.app ?? window.app;
    const workflows = () => app()?.extensionManager?.workflow;
    const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

    /** Wait until `is` holds, for a minute at most: a first load is slow. */
    async function until(is) {
        for (let left = 600; left > 0; left--) {
            try {
                if (is()) return true;
            } catch {
                // Not there yet.
            }
            await sleep(100);
        }
        return false;
    }

    /** ComfyUI is up and has put back the tabs it had open. */
    const up = until(() => app()?.graph && workflows()?.getWorkflowByPath && workflows().tabsRestored !== false);

    let asked = 0;
    async function open({ path, kind, title }) {
        const turn = ++asked;
        if (!(await up) || turn !== asked) return;
        try {
            const store = workflows();
            let file = path ? store.getWorkflowByPath(path) : null;
            if (path && !file) {
                await store.syncWorkflows?.();
                file = store.getWorkflowByPath(path);
            }
            if (file) {
                if (store.activeWorkflow?.path !== file.path) {
                    if (!file.isLoaded) await file.load();
                    await app().loadGraphData(file.activeState, true, true, file);
                }
            } else if (kind) {
                // A blueprint has no file of its own: it opens as a workflow that is not saved.
                const answer = await fetch(`./openjammer-workflow/${encodeURIComponent(kind)}`);
                if (!answer.ok) throw new Error('its workflow is not here');
                const workflow = await answer.json();
                // One that was exported for the API is no graph yet.
                if (Array.isArray(workflow.nodes)) await app().loadGraphData(workflow, true, true, title);
                else await app().loadApiJson(workflow, title);
            }
            say({ opened: true });
        } catch (error) {
            say({ failed: String(error?.message ?? error) });
        }
    }

    window.addEventListener('message', ({ source, data }) => {
        if (source !== window.parent || !data || data.openjammer !== true) return;
        if (data.open) void open(data.open);
        if (data.save) void app()?.extensionManager?.command?.execute('Comfy.SaveWorkflow');
    });

    let was = null;
    void up.then(() => setInterval(() => {
        const now = Boolean(workflows()?.activeWorkflow?.isModified);
        if (now !== was) say({ changed: (was = now) });
    }, 400));
    say({ ready: true });
})();
