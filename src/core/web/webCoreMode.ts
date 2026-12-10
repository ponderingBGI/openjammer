/**
 * `?core=web`: the interface on an engine that runs in this page. The engine
 * starts (`webCore.ts`), and the same session and graph binding as for an
 * engine on the computer are attached to it, over a channel in the page.
 */

import { logger } from '../../utils/log';
import { openCoreMode, type CoreGraphBinding } from '../coreGraph';
import { startWebCore, type WebCore } from './webCore';

const log = logger('core');

/** The page's engine and the binding on it, once both are up. */
export async function startWebCoreMode(): Promise<{ core: WebCore; binding: CoreGraphBinding }> {
    const core = await startWebCore();
    for (const problem of core.problems) log.warn(`the engine in this page left something out: ${problem}`);
    // `url` names no address: the engine is reached through `socket`.
    const { binding, connected } = openCoreMode({ url: 'page:', word: core.word }, core.socket);
    await connected;
    return { core, binding };
}
