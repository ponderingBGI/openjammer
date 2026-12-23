/**
 * Keys a node on screen answers when it is the one selected: `Enter` (its
 * one action, such as Allow) and the level keys, `E` to show what is inside
 * it (a written node's source) and `Q` to leave that again. The canvas asks
 * here first (`NodeCanvas.tsx`); a node registers while it has something to
 * do. A leaf with no imports, so the canvas need not load the core's chunk.
 */

export interface NodeKeys {
    /** `Enter` on the selected node: true when it did something. */
    enter?: () => boolean;
    /** `E` on the selected node: true when it showed what is inside it. */
    inside?: () => boolean;
}

const nodes = new Map<string, NodeKeys>();
let leaving: (() => void) | null = null;

/** Answer keys for `node` until the returned function is called. */
export function setNodeKeys(node: string, keys: NodeKeys): () => void {
    nodes.set(node, keys);
    return () => {
        if (nodes.get(node) === keys) nodes.delete(node);
    };
}

/** What `node` answers, if anything. */
export function nodeKeys(node: string): NodeKeys | undefined {
    return nodes.get(node);
}

/** While something shown inside a node is open, `Q` closes it: until the returned function is called. */
export function setLeave(leave: () => void): () => void {
    leaving = leave;
    return () => {
        if (leaving === leave) leaving = null;
    };
}

/** `Q`: close what is shown inside a node, if anything is. */
export function leaveInside(): boolean {
    if (!leaving) return false;
    leaving();
    return true;
}
