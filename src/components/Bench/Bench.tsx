import { useState } from 'react';
import { Banner, Button } from '@openjammer/oj-ui';
import { useCanvasStore } from '../../store/canvasStore';
import { useGraphStore } from '../../store/graphStore';
import { useCoreLive } from '../../core/coreLiveStore';
import { useCoreRuntime } from '../../core/coreRuntime';
import { restartPlugin } from '../../core/corePlugins';
import { coreBenchCards, coreBenchCopy } from './coreBench';
import { useFollowsDock } from '../Dock/dockMotion';
import './Bench.css';

/** Select a node and bring it to the middle of the canvas. */
function showNode(node: string): void {
    const placed = useGraphStore.getState().nodes.get(node);
    if (!placed) return;
    const canvas = useCanvasStore.getState();
    const rect = canvas.canvasRect;
    const width = rect?.width || window.innerWidth;
    const height = rect?.height || window.innerHeight;
    canvas.setPan({ x: width / 2 - (placed.position.x + 120) * canvas.zoom, y: height / 2 - (placed.position.y + 80) * canvas.zoom });
    useGraphStore.setState({ selectedNodeIds: new Set([node]), selectedConnectionIds: new Set() });
}

/** What the engine says of the plugins that stopped, one card each. */
export function Bench() {
    const follow = useFollowsDock<HTMLElement>();
    const plugins = useCoreLive((state) => state.plugins);
    const session = useCoreRuntime((state) => state.binding?.session);
    const ghost = useCanvasStore((state) => state.ghostMode);
    // Past the first three, the rest are one press away: all of them, each with its own Show node.
    const [all, setAll] = useState(false);
    const cards = coreBenchCards(plugins, (_node, kind) => {
        const plugin = session?.kinds.get(kind)?.plugin;
        return plugin ? { name: plugin.name, instrument: plugin.instrument } : undefined;
    });
    if (cards.length === 0) return null;
    if (ghost) return <button ref={follow} className="plugin-bench__ghost" type="button" aria-label={`${cards.length} plugin reports`}>{cards.length}</button>;
    const visible = all ? cards : cards.slice(0, 3);
    return <aside ref={follow} className="plugin-bench" aria-label="Plugin reports">
        {visible.map((card) => {
            const words = coreBenchCopy(card);
            return <Banner
                key={card.node}
                tone="warning"
                title={words.title}
                message={words.message}
                data-bench-node={card.node}
                actions={<>
                    <Button variant="primary" onClick={() => void restartPlugin(card.node)}>Restart</Button>
                    <Button variant="ghost" onClick={() => showNode(card.node)}>Show node</Button>
                </>}
            />;
        })}
        {cards.length > 3 && <button type="button" className="plugin-bench__more" aria-expanded={all} onClick={() => setAll((value) => !value)}>{all ? 'Show fewer' : `${cards.length - 3} more stopped`}</button>}
        <span className="sr-only" aria-live="polite">{cards.at(-1)?.pluginName} stopped — audio continues.</span>
    </aside>;
}
