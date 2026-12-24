/**
 * An `audio.slicer` cut at the hits of its sample: what the engine finds in it
 * (`wave <hash>`) goes into its `hits`, for whoever puts the sample there, a
 * hand or the assistant.
 */

import type { CoreGraphBinding } from './coreGraph';
import { scopeOf, splitStoreId } from './coreGroups';
import { parseBlobRef } from './coreLive';
import { findSong, type FoundSong } from './coreSongs';
import { formatNumber, quoteText, type CoreNode } from './protocol';

export const SLICER = 'audio.slicer';

/** As many hits as are kept: more than there are pieces, for a crop that leaves some out. */
const KEPT = 128;
/** As many pieces as a slicer gets by itself: a grid of pads. */
const PADS = 16;
/** A hit this soon, in seconds, is the start. */
const SOON = 0.03;
/** Quieter than this part of the loudest is silence. */
const SILENT = 0.05;
/** How long the engine may look at a sample, in milliseconds. */
const LOOKED = 20_000;

/**
 * The inputs that cut a slicer at what was found in its sample. One with fewer
 * than two hits is cut evenly, and so has none of the sample before it.
 */
export function hitInputs(found: FoundSong | null, sets: ReadonlyMap<string, string>): Record<string, string | null> {
    if (!found || found.hits.length < 2) return sets.has('hits') ? { hits: null } : {};
    const { hits, seconds, bands } = found;
    const first = Math.min(...hits);
    const loudest = bands.reduce((most, one) => Math.max(most, one), 0);
    // A take begins when somebody pressed Record and not with its first hit: a pad that begins with that silence is late.
    const before = bands.subarray(0, Math.max(0, Math.floor((first / seconds) * (bands.length / 3)) - 1) * 3);
    const late = first >= SOON && !sets.has('start') && before.every((one) => one <= loudest * SILENT);
    const count = hits.length + (late || first < SOON ? 0 : 1);
    return {
        hits: quoteText(hits.slice(0, KEPT).map((hit) => formatNumber(Math.round(hit * 10_000) / 10_000)).join(' ')),
        // Rounded down, so that nothing of the hit is lost.
        ...(late ? { start: formatNumber(Math.floor((first / seconds) * 100_000) / 100_000) } : {}),
        ...(sets.has('slices') ? {} : { slices: String(Math.min(PADS, count)) }),
    };
}

/** The node a store id names, inside a group too. */
function nodeOf(binding: CoreGraphBinding, nodeId: string): CoreNode | undefined {
    const { holder, local } = splitStoreId(nodeId);
    return scopeOf(binding.model(), binding.session.insides, holder)?.model.patch.nodes.get(local);
}

const sampleOf = (node: CoreNode | undefined) => (node?.kind === SLICER ? parseBlobRef(node.sets.get('sample') ?? '')?.hash : undefined);

/** Cut a slicer at the hits of the sample it was just given, unless it has another by the time they are found. */
export async function cutAtHits(binding: CoreGraphBinding, nodeId: string): Promise<void> {
    const hash = sampleOf(nodeOf(binding, nodeId));
    if (!hash) return;
    const found = await findSong(binding.session, hash, LOOKED);
    const node = nodeOf(binding, nodeId);
    if (!node || sampleOf(node) !== hash) return;
    const { hits, ...more } = hitInputs(found, node.sets);
    if (hits !== undefined) await binding.setInput(nodeId, 'hits', hits, 'Cut at its hits', more);
}

/**
 * The lines of an edit, with the hits of every sample it gives a slicer: the
 * cut is part of the same step. A line that says `hits` or `even` itself is
 * left alone. `found` is undefined for a sample nobody has looked at yet, and
 * those are in `unread`.
 */
export function linesCutAtHits(
    lines: readonly string[],
    after: (group: string | undefined, node: string) => CoreNode | undefined,
    found: (hash: string) => FoundSong | null | undefined,
): { lines: string[]; cut: string[]; unread: string[] } {
    const [cut, unread] = [new Set<string>(), new Set<string>()];
    const all = lines.flatMap((line) => {
        // A card that has the sample may be made a slicer too.
        const [, scope = '', group, made, set, turned] = /^(inside (\S+) )?(?:node (\S+) audio\.slicer .*\bsample=blob:|set (\S+)\.sample blob:|kind (\S+) audio\.slicer$)/.exec(line) ?? [];
        const id = made ?? set ?? turned;
        const node = id === undefined ? undefined : after(group, id);
        const hash = sampleOf(node);
        if (!hash) return [line];
        const own = lines.some((one) => (one.startsWith(`${scope}node ${id} `) && / (hits|even)=/.test(one)) || one.startsWith(`${scope}set ${id}.hits `) || one.startsWith(`${scope}set ${id}.even `));
        if (own) return [line];
        const song = found(hash);
        if (song === undefined) unread.add(hash);
        const inputs = Object.entries(hitInputs(song ?? null, node!.sets));
        if (song) cut.add(id!);
        return [line, ...inputs.map(([port, value]) => (value === null ? `${scope}unset ${id}.${port}` : `${scope}set ${id}.${port} ${value}`))];
    });
    return { lines: all, cut: [...cut], unread: [...unread] };
}
