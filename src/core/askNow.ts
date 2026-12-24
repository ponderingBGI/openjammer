/** What an output of the patch says, asked of the engine: what the page last heard of it is up to a frame old. */

import type { CoreSession } from './CoreSession';

export const numberIn = (value: string | undefined): number => Number(value ?? 0) || 0;

/** What an output says now. */
export async function askNow(session: Pick<CoreSession, 'watch' | 'values'>, ref: string): Promise<number> {
    const said = await session.watch(ref);
    return numberIn(said.lines.find(({ head, rest }) => head === 'value' && rest.startsWith(`${ref} `))?.rest.split(' ')[1] ?? session.values.get(ref));
}
