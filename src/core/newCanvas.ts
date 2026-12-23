/**
 * File > New Canvas: everything on the canvas goes, as one step of undo.
 *
 * The song is not the canvas's: the dock goes on showing its tracks, so the
 * nodes they play through stay, and the transport they run on with them. A
 * track's pan and level go with the instruments they were for, so that every
 * track has its card and can be wired to what comes next. A device that is
 * plugged in comes back when it is played, as it does in a new project.
 */

import { useGraphStore } from '../store/graphStore';
import { TRACK_KIND, TRANSPORT_KIND } from './backstage';
import { welcomeDevices } from './coreDevices';
import { useCoreRuntime } from './coreRuntime';
import { splitRef, type CoreDoc } from './protocol';

/** The nodes at the top of the patch that New Canvas takes away. */
function cleared(patch: CoreDoc): string[] {
    const kept = new Set<string>();
    for (const [id, node] of patch.nodes) if (node.kind === TRACK_KIND) kept.add(id);
    for (const [to, from] of patch.wires) {
        const source = splitRef(from)[0];
        if (patch.nodes.get(splitRef(to)[0])?.kind === TRACK_KIND && patch.nodes.get(source)?.kind === TRANSPORT_KIND) kept.add(source);
    }
    return [...patch.nodes.keys()].filter((id) => !kept.has(id));
}

/** Empty the canvas. Nothing is asked first: one undo brings all of it back. */
export function newCanvas(): void {
    welcomeDevices();
    const patch = useCoreRuntime.getState().binding?.model().patch;
    const nodes = patch ? cleared(patch) : [];
    if (!nodes.length) return;
    useGraphStore.setState({ selectedNodeIds: new Set(nodes), selectedConnectionIds: new Set() });
    useGraphStore.getState().deleteSelected();
}
