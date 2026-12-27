/** What is found takes the place of the card that is selected: an instrument that of an instrument, an effect that of an effect. Its cables stay, and it is one step of undo. */

import { nodeName } from '../engine/registry';
import type { GraphNode } from '../engine/types';
import type { CoreGraphBinding } from './coreGraph';
import { placeOf } from './families';
import { playInstrument } from './names';
import { CORE_KIND_KEY } from './nodeKeys';
import { kindTitle } from './projection';
import type { Kind } from './protocol';
import { recordedOf } from './recorded';

const top = (kind: Kind) => placeOf(kind).split('/')[0]!;
const TAKES: ReadonlySet<string> = new Set(['instruments', 'effects']);

/** How the card is called that `kind` could take the place of. Undefined where there is none, or where it is that already. */
export function placeFor(binding: Pick<CoreGraphBinding, 'session'>, node: GraphNode | undefined, kind: string): string | undefined {
    const { kinds } = binding.session;
    const [was, now] = [kinds.get(String(node?.data[CORE_KIND_KEY])), kinds.get(kind)];
    return node && was && now && was !== now && TAKES.has(top(now)) && top(was) === top(now) ? nodeName(node) : undefined;
}

export async function takePlace(binding: CoreGraphBinding, node: GraphNode, kind: string): Promise<void> {
    const now = binding.session.kinds.get(kind)!;
    if (top(now) === 'instruments') await playInstrument(node.id, recordedOf(kind) ?? { kind, name: kindTitle(now), sets: {} });
    else await binding.swapKind(node.id, kind, `Play through ${kindTitle(now)}`);
}
