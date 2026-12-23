/**
 * On the card of a plugin that is not on this computer, where it is one the app
 * can fetch (`morePlugins.ts`): the button that gets it, as Enter on the chosen
 * card does. It fills up just above the card; then the node plays, with the
 * wires and values it kept.
 */

import { useCallback, useEffect, type ReactNode } from 'react';
import { Button, IconDownload } from '@openjammer/oj-ui';
import type { GraphNode } from '../../engine/types';
import { useCoreRuntime } from '../../core/coreRuntime';
import { inWebCore } from '../../core/coreSwitch';
import { tauriBridge } from '../../core/desktopBridge';
import { fetchFor, offeredFor, useMorePlugins } from '../../core/morePlugins';
import type { Kind } from '../../core/protocol';
import { HINTS } from '../../hints';
import { useCanvasNavigationStore } from '../../store/canvasNavigationStore';
import { setNodeKeys } from './selectedNodeKeys';

/** How far above the card it fills up. */
const ABOVE = 56;

/** `children` is what the card says when it cannot be fetched. */
export function CoreMissingPlugin({ node, kind, children }: { node: GraphNode; kind: Kind; children: ReactNode }) {
    const plugin = useMorePlugins((state) => (inWebCore() ? undefined : offeredFor(state.offered, kind.id, kind)));
    const { id, position: { x, y } } = node;
    const get = useCallback(() => {
        const binding = useCoreRuntime.getState().binding;
        const bridge = tauriBridge();
        if (binding && bridge && plugin) void fetchFor(binding, plugin, kind, bridge, { x, y: y - ABOVE }, useCanvasNavigationStore.getState().currentViewNodeId);
    }, [plugin, kind, x, y]);
    useEffect(() => (plugin ? setNodeKeys(id, {
        enter: () => {
            get();
            return true;
        },
    }) : undefined), [id, plugin, get]);
    if (!plugin) return children;
    return <Button variant="primary" hint={HINTS.pluginGet} onClick={get}><IconDownload size={14} aria-hidden /> Get {plugin.name}</Button>;
}
