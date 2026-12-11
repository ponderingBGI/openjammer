/**
 * Studio's choices, as pure logic: which generator nodes it shows, which one,
 * and the edit that adds the first (or another) generator. No React, no
 * session. Studio itself is `components/Studio/StudioSurface.tsx`.
 *
 * - **Which nodes.** The generators at the top of the patch, in the patch's
 *   order. Studio is one generator and its pictures: one inside a group is
 *   the canvas's to show.
 * - **Which kind a new one is.** The first generator kind this engine allows:
 *   ChatGPT (`picture.codex`) before Gemini (`picture.banana`), then the
 *   others in the order the generator mark lists them. A kind with no worker
 *   needs no allowing.
 * - **Where it goes.** Right of everything on the paper, at the top, so the
 *   canvas shows it beside what was there and nothing moves.
 */

import type { Position } from '../engine/types';
import { generatorKinds, generatorOf } from './corePictures';
import { emptyOverlay, nodeSize, positionOf, type CoreModel } from './projection';
import { freeId } from './projection';
import type { CoreDoc, Kind } from './protocol';
import { takeWords, type Take } from './pictureRefs';

/** The generators Studio offers first, in this order; the rest follow as the generator mark lists them. */
const FIRST: readonly RegExp[] = [/^picture\.codex$/, /^picture\.banana$/];

/** Every generator kind, in the order Studio offers them. */
export function studioKinds(kinds: Iterable<Kind>): Kind[] {
    const all = generatorKinds(kinds);
    const rank = (kind: Kind) => {
        const at = FIRST.findIndex((test) => test.test(kind.id));
        return at < 0 ? FIRST.length : at;
    };
    // A stable sort: kinds of one rank keep the mark's order.
    return all.map((kind, at) => ({ kind, at })).sort((a, b) => rank(a.kind) - rank(b.kind) || a.at - b.at).map(({ kind }) => kind);
}

/** Whether the engine runs a kind's jobs without asking: no worker, or one the person allowed. */
export function kindAllowed(kind: Pick<Kind, 'worker' | 'allowed'>): boolean {
    return kind.worker === undefined || kind.allowed !== false;
}

/**
 * The kind a new generator is: the first one allowed; else (none allowed)
 * the first there is, whose Allow Studio shows; null when there is no
 * generator kind at all.
 */
export function newGeneratorKind(kinds: Iterable<Kind>): { kind: Kind; allowed: boolean } | null {
    const offered = studioKinds(kinds);
    const allowed = offered.find(kindAllowed);
    if (allowed) return { kind: allowed, allowed: true };
    return offered[0] ? { kind: offered[0], allowed: false } : null;
}

/** The generator nodes at the top of a patch, in its order. */
export function studioNodes(patch: CoreDoc, kinds: ReadonlyMap<string, Kind>): string[] {
    return [...patch.nodes].filter(([, node]) => generatorOf(kinds.get(node.kind)) !== null).map(([id]) => id);
}

/** The node Studio shows: the one chosen while it is there, else the first. */
export function shownNode(nodes: readonly string[], chosen: string | null): string | null {
    return chosen !== null && nodes.includes(chosen) ? chosen : (nodes[0] ?? null);
}

/** The gap left between what is on the paper and a generator Studio adds. */
const GAP = 80;

/**
 * Where a generator Studio adds goes: right of every node on the paper, level
 * with the highest. `at` reads where a node is drawn (the canvas's own
 * positions, for nodes the page laid out).
 */
export function generatorPlace(model: CoreModel, at: (id: string) => Position | undefined = (id) => positionOf(model, emptyOverlay(), id)): Position {
    const ids = [...model.patch.nodes.keys()];
    if (!ids.length) return { x: 120, y: 80 };
    let right = -Infinity;
    let top = Infinity;
    for (const id of ids) {
        const p = at(id) ?? { x: 0, y: 0 };
        const size = nodeSize(model, model.patch.nodes.get(id)!.kind, id);
        right = Math.max(right, p.x + size.width);
        top = Math.min(top, p.y);
    }
    return { x: Math.round(right + GAP), y: Math.round(top) };
}

/**
 * The lines that add a generator of `kind` with inputs set as written
 * (`prompt="a boat"`, `shape="wide"`): its node, and its place. One edit.
 */
export function newGeneratorLines(model: CoreModel, kind: string, sets: Readonly<Record<string, string>>, claimed: ReadonlySet<string>, place: Position): { id: string; lines: string[] } {
    const id = freeId(model, kind, claimed);
    const words = Object.entries(sets).map(([port, value]) => `${port}=${value}`);
    return {
        id,
        lines: [
            [`node ${id} ${kind}`, ...words].join(' '),
            `layout node ${id} place x=${place.x} y=${place.y}`,
        ],
    };
}

/** A take's file name, when it is saved: its first words, then its number. */
export function takeFileName(take: Take, number: number): string {
    const words = takeWords(take).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
    return `${words || 'picture'}-${number}.png`;
}
