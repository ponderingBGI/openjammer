/** The way out of a song to all of them. */

import { inDesktopCore, inWebCore } from '../../core/coreSwitch';
import { useWebProject } from '../../core/web/webProjectStore';
import { useUiViewStore } from '../../store/uiViewStore';

/** Whether songs are kept here at all: an engine behind a door has the one it was started on. */
export const keepsSongs = (): boolean => inDesktopCore() || (inWebCore() && useWebProject.getState().actions !== null);

/** Step back until the song is a sheet among the others. False where there are none. */
export function openSongs(): boolean {
    if (!keepsSongs()) return false;
    useUiViewStore.getState().setSurface('songs');
    return true;
}
