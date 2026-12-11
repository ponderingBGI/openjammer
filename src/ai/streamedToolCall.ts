/**
 * One streamed agent tool call against the live graph, and the
 * {@link DspNodeRegistrar} behind `author_dsp_node` / `author_code_node`: those
 * register an addable command-palette entry, remembered for the session.
 *
 * Its own module so the agent's tools load with the first turn
 * (`store/agentSessionStore.ts` imports it on demand), not with the first paint.
 */

import { register as registerCommand } from '../store/commandRegistry';
import type { ActionCtx } from '../store/commandRegistry';
import {
    dspPluginIdFor,
    wasmPluginIdFor,
    makeDspNodeDefinition,
    registerDynamicPlugin,
} from '../engine/dynamicRegistry';
import { getInvoke } from './tauri';
import { authorCodeNode, type AuthoredNodeResult } from './codeNodeAuthor';
import type { ParamDecl } from '../engine/manifest';
import type { Position } from '../engine/types';
import { useGraphStore } from '../store/graphStore';
import { useCanvasStore } from '../store/canvasStore';
import { useCanvasNavigationStore } from '../store/canvasNavigationStore';
import type { AgentToolCall, AuthorDspNodeArgs } from './types';
import { applyToolCall, type DspNodeRegistrar } from './tools';
import { createGraphStoreApi } from './graphAdapter';
import { createPlanEnv } from './planAdapter';
import { createEnvPort } from './envAdapter';
import { createArrangementPort } from './arrangementAdapter';
import type { ActionChip } from '../store/agentSessionStore';

export { coreBinding, runCoreTool } from './coreTools';

/**
 * Register a dynamic plugin (carrying its REAL params, M6) AND its palette/menu
 * Action under the open `pluginId`, returning a combined unregister. Shared by
 * `author_dsp_node` and the `author_code_node` authoring bridge so both surface
 * an "Add …" entry and stamp the open identity on the node they create.
 *
 * `params` (M6) flow into the dynamic def's manifest so AutoParamPanel renders the
 * node's true controls; empty for the stored-source path. The returned undo
 * unregisters BOTH the palette/menu Action AND the dynamic plugin, so removing the
 * node leaves no orphaned identity behind.
 */
function registerAuthoredNode(opts: {
    pluginId: string;
    name: string;
    faustSource: string;
    description?: string;
    compiled?: boolean;
    nIn?: number;
    nOut?: number;
    params?: ParamDecl[];
}): () => void {
    const commandId = `ai.dsp.${slug(opts.name)}`;
    const unregisterPlugin = registerDynamicPlugin(
        opts.pluginId,
        makeDspNodeDefinition({
            name: opts.name,
            faustSource: opts.faustSource,
            description: opts.description,
            params: opts.params,
        }),
    );
    const unregisterCommand = registerCommand({
        id: commandId,
        title: `Add ${opts.name}`,
        group: 'AI DSP',
        path: ['AI DSP'],
        keywords: ['ai', 'dsp', 'faust', 'effect', opts.name, ...(opts.description ? [opts.description] : [])],
        targets: ['global', 'canvasPoint', 'selection'],
        surfaces: ['palette', 'menu'],
        run: (ctx?: ActionCtx) => {
            const pos = ctx?.point ?? viewportCenter();
            const parentId = ctx?.node?.id ?? useCanvasNavigationStore.getState().currentViewNodeId;
            const nodeId = useGraphStore.getState().addNode('effect', pos, parentId, {
                aiDsp: true,
                aiDspName: opts.name,
                faustSource: opts.faustSource,
                description: opts.description ?? '',
                compiled: opts.compiled ?? false,
                nIn: opts.nIn ?? 1,
                nOut: opts.nOut ?? 1,
            });
            // Stamp the OPEN identity on the added node (type stays 'effect').
            useGraphStore.getState().setNodePluginId(nodeId, opts.pluginId);
        },
    });
    // Reverting unregisters BOTH the action AND the dynamic plugin.
    return () => {
        unregisterCommand();
        unregisterPlugin();
    };
}

const dspRegistrar: DspNodeRegistrar = {
    registerDspNode(args: AuthorDspNodeArgs): () => void {
        // Open identity follows the kernel: a compiled wasm hash keys
        // `ai.wasm.<hash>`, else the stored Faust source keys `ai.dsp.<srcHash>`.
        const pluginId = args.wasmHash
            ? wasmPluginIdFor(args.wasmHash)
            : dspPluginIdFor(args.faustSource);
        return registerAuthoredNode({
            pluginId,
            name: args.name,
            faustSource: args.faustSource,
            description: args.description,
            compiled: args.compiled,
            nIn: args.nIn,
            nOut: args.nOut,
            params: args.params,
        });
    },

    registerCodeNode(args): () => void {
        // Author reversibly: register the source-fallback synchronously, then (on
        // native) upgrade in place to the compiled `ai.wasm.<hash>` node carrying
        // the real validated params. `dispose` tears down whatever is registered.
        const invoke = getInvoke();
        const { dispose } = authorCodeNode(args, {
            register: (id, name, source, params, description) => ({
                unregister: registerAuthoredNode({
                    pluginId: id,
                    name,
                    faustSource: source,
                    description,
                    compiled: id.startsWith('ai.wasm.'),
                    params,
                }),
            }),
            sourcePluginId: (source) => dspPluginIdFor(source),
            wasmPluginId: (hash) => wasmPluginIdFor(hash),
            invokeAuthor: invoke
                ? async (source, lang) =>
                      (await invoke('author_wasm_node', { source, lang })) as AuthoredNodeResult
                : null,
            parseManifestParams: parseManifestParams,
        });
        return dispose;
    },
};

/** Lift the `params` out of a serialized v1 manifest JSON (native author result). */
function parseManifestParams(manifestJson: string): ParamDecl[] {
    try {
        const parsed = JSON.parse(manifestJson) as { params?: ParamDecl[] };
        return Array.isArray(parsed.params) ? parsed.params : [];
    } catch {
        return [];
    }
}

function viewportCenter(): Position {
    const rect = useCanvasStore.getState().canvasRect;
    const screenCenter: Position = {
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2,
    };
    return useCanvasStore.getState().screenToCanvas(screenCenter);
}

/** Slugify a node name for a stable command id. */
function slug(name: string): string {
    return name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'node';
}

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
            dspRegistrar,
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
