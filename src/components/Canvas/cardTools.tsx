/**
 * What a hand can do to a card, and which way each of it lies. A way never
 * changes: up asks, right makes another, down throws away, left unplugs. What
 * only some cards have lies between those, so nothing moves to make room.
 */

import type { ReactNode } from 'react';
import { IconAsk, IconBin, IconDuplicate, IconGroup, IconInside, IconKnob, IconRestart, IconUngroup, IconUnplug, IconWindow, type HintEntry } from '@openjammer/oj-ui';
import type { GraphNode } from '../../engine/types';
import { useCoreLive } from '../../core/coreLiveStore';
import { useCoreRuntime } from '../../core/coreRuntime';
import { isPluginNode, learnControl, restartPlugin, toggleEditor } from '../../core/corePlugins';
import { HINTS } from '../../hints';
import { buildMenuCtx } from '../../store/actionContext';
import { getCommand } from '../../store/commandRegistry';
import { useGraphStore } from '../../store/graphStore';
import { keyComboToString, useKeybindingsStore } from '../../store/keybindingsStore';
import { goInside, hasInside } from './goInside';

export interface CardTool {
    id: string;
    /** Degrees from straight up, clockwise. */
    way: number;
    icon: ReactNode;
    hint: HintEntry;
    run: () => void;
}

/** What the canvas itself does to the cards that are chosen. */
export interface CardVerbs {
    ask: () => void;
    duplicate: () => void;
    unplug: () => void;
    remove: () => void;
}

/** The key a person has for it now, not the one it came with. */
function keysOf(action: string): string | undefined {
    const combo = useKeybindingsStore.getState().getBinding(action);
    return combo ? keyComboToString(combo) : undefined;
}

export function cardTools(node: GraphNode, verbs: CardVerbs): CardTool[] {
    const graph = useGraphStore.getState();
    const chosen = [...graph.selectedNodeIds];
    const ctx = buildMenuCtx({ point: node.position, node });
    const command = (id: string) => {
        const action = getCommand(id);
        return action && action.enabled?.(ctx) !== false ? action : undefined;
    };
    const group = command('node.group.core');
    const ungroup = command('node.ungroup.core');
    const plugin = isPluginNode(useCoreRuntime.getState().binding?.session ?? null, node.id);
    const { state, editor } = (plugin && useCoreLive.getState().plugins[node.id]) || { state: 'starting', editor: false };

    const tools: (CardTool | false | undefined)[] = [
        { id: 'ask', way: 0, icon: <IconAsk />, hint: { ...HINTS.cardAsk, keys: keysOf('commandBar.toggle') }, run: verbs.ask },
        plugin && state === 'running' && { id: 'window', way: 45, icon: <IconWindow />, hint: { hint: editor ? 'Close its window' : 'Open its window' }, run: () => void toggleEditor(node.id) },
        plugin && state === 'stopped' && { id: 'restart', way: 45, icon: <IconRestart />, hint: HINTS.cardRestart, run: () => void restartPlugin(node.id) },
        !plugin && chosen.length < 2 && hasInside(node) && { id: 'inside', way: 45, icon: <IconInside />, hint: { hint: 'Go inside', keys: keysOf('canvas.enterNode') }, run: () => void goInside(node) },
        { id: 'duplicate', way: 90, icon: <IconDuplicate />, hint: { ...HINTS.cardDuplicate, keys: keysOf('canvas.duplicate') }, run: verbs.duplicate },
        plugin && state === 'running' && { id: 'learn', way: 135, icon: <IconKnob />, hint: HINTS.cardLearn, run: () => void learnControl(node.id) },
        { id: 'remove', way: 180, icon: <IconBin />, hint: { ...HINTS.cardRemove, keys: keysOf('edit.delete') }, run: verbs.remove },
        chosen.some((id) => graph.getConnectionsForNode(id).length > 0) && { id: 'unplug', way: 270, icon: <IconUnplug />, hint: HINTS.cardUnplug, run: verbs.unplug },
        // One card alone can be grouped too, by name; here it would only be in the way.
        chosen.length > 1 && group && { id: 'group', way: 315, icon: <IconGroup />, hint: HINTS.cardGroup, run: () => group.run(ctx) },
        chosen.length < 2 && ungroup && { id: 'ungroup', way: 315, icon: <IconUngroup />, hint: HINTS.cardUngroup, run: () => ungroup.run(ctx) },
    ];
    return tools.filter((tool): tool is CardTool => Boolean(tool));
}
