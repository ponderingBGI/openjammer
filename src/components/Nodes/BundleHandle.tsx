/**
 * A node's bundle handle: the outputs the old app bundled (a keyboard's rows,
 * a group's outputs) picked up as one, to be dropped on a node
 * (`docs/bundled-cables.md`). Drawn as a long socket with a groove for each
 * output, at the foot of the card's outputs; the canvas draws and drops what
 * is picked up (`Canvas/bundleDrag.ts`).
 */

import type { MouseEvent as ReactMouseEvent } from 'react';
import { Hint, type CableKind } from '@openjammer/oj-ui';
import { HINTS } from '../../hints';
import { useBundleDrag } from '../Canvas/bundleDrag';
import './BundleHandle.css';

export interface BundleHandleProps {
    /** The store id of the node. */
    nodeId: string;
    /** The outputs it carries, by their core names, in order. */
    outputs: readonly string[];
    /** The colour of what they carry. */
    kind: CableKind;
}

export function BundleHandle({ nodeId, outputs, kind }: BundleHandleProps) {
    const pick = (event: ReactMouseEvent<HTMLSpanElement>) => {
        if (event.button !== 0) return;
        // Neither a drag of the card nor a box on the canvas: the bundle is in hand.
        event.preventDefault();
        event.stopPropagation();
        const box = event.currentTarget.getBoundingClientRect();
        useBundleDrag.getState().pick(
            { source: nodeId, outputs, wires: [], from: [] },
            kind,
            { x: event.clientX, y: event.clientY },
            { x: box.left + box.width / 2, y: box.top + box.height / 2 },
        );
    };
    return (
        <span className="oj-bundle-handle-row">
            <Hint {...HINTS.bundleHandle}>
                <span
                    className={`oj-bundle-handle oj-bundle-handle--${kind}`}
                    data-bundle-handle={nodeId}
                    data-bundle-outputs={outputs.join(' ')}
                    aria-label={`${outputs.length} outputs at once`}
                    onMouseDown={pick}
                >
                    {outputs.slice(0, 4).map((name) => <span key={name} className="oj-bundle-handle__groove" />)}
                </span>
            </Hint>
        </span>
    );
}
