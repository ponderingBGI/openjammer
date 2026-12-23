/**
 * The open half of node identity: a map from a string id to a node definition.
 *
 * {@link NodeType} is a closed union, but the engine's kinds are known only at
 * run time. Each kind registers its definition here, and a node carries that id
 * as its `pluginId` beside its closed `type` (`'effect'`), so its name, ports
 * and parameters come from the kind.
 *
 * No React and no store here, so any module can use it.
 */

import type { NodeDefinition } from './types';

// ============================================================================
// Hosted native plugins (VST2/VST3/CLAP/AU)
// ============================================================================

export interface HostedParamDescriptor {
    id: number;
    name: string;
    min: number;
    max: number;
    default: number;
    module?: string;
    flags?: number;
    unit?: string;
}

export interface HostedPluginDescriptor {
    uid: string;
    name: string;
    vendor: string;
    path: string;
    format: string;
    is_instrument: boolean;
    ports: { audio_in: number; audio_out: number };
    param_count: number;
    params?: HostedParamDescriptor[];
    latency_samples: number;
    features?: string[];
    has_gui?: boolean;
}

export const HOSTED_PLUGIN_DESCRIPTOR_KEY = 'hostedPluginDescriptor';

/**
 * The `defaultData` key the dynamic def stashes its REAL manifest params under
 * (M6). `manifestForDynamic` reads it to build the node's `AutoParamPanel`
 * surface. Kept as a string constant so producer + consumer never drift.
 */
export const AI_MANIFEST_PARAMS_KEY = 'aiManifestParams';

// ============================================================================
// Store (framework-free singleton, mirroring commandRegistry's shape)
// ============================================================================

/** Insertion-ordered map of open id -> dynamic NodeDefinition. */
const plugins = new Map<string, NodeDefinition>();

// ============================================================================
// Public API
// ============================================================================

/**
 * Register a dynamic plugin definition under `id`, replacing any existing entry
 * with the same id (idempotent for re-author / re-load). Returns an unregister
 * function so the caller — the agent session's reversible authoring, or a React
 * effect — can clean up.
 */
export function registerDynamicPlugin(id: string, def: NodeDefinition): () => void {
    plugins.set(id, def);
    return () => unregisterDynamicPlugin(id);
}

/** Remove a dynamic plugin by id. No-op if it isn't registered. */
export function unregisterDynamicPlugin(id: string): void {
    plugins.delete(id);
}

/** Look up a dynamic plugin definition by open id. */
export function getDynamicPlugin(id: string): NodeDefinition | undefined {
    return plugins.get(id);
}

/** Test-only: drop every registered dynamic plugin. Not used by app code. */
export function _resetDynamicRegistryForTests(): void {
    plugins.clear();
}
