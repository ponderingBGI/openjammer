/**
 * Everything that runs only on the core (`?core=1`), as one chunk `main.tsx`
 * loads with `import()` when the switch is on: the session and its graph
 * binding, the interface parts only a served patch shows (its library), and
 * the top pill's hold on the patch's transport. A page without the switch never downloads
 * any of it.
 */

import { CoreStatusHost } from '../components/CoreStatus/CoreStatusHost';
import { CoreDrivenList, CoreFace, CoreMakeDownstream } from '../components/Nodes/CoreFace';
import { CoreLivePanel } from '../components/Nodes/CoreLiveFaces';
import { CoreOutputs } from '../components/Nodes/CoreOutputs';
import { CorePictureCard } from '../components/Nodes/CorePictureCard';
import { CorePhotoCard } from '../components/Nodes/CorePhotoCard';
import { TrackFace } from '../components/Nodes/TrackFace';
import { CoreNodePill, CoreWrittenSource } from '../components/Nodes/CoreWritten';
import { CoreLibraryHost } from '../components/Library/CoreLibraryPanel';
import { dropTakeOnCanvas } from './corePhotos';
import { dropFiles, placeSound } from './dropFiles';
import { AddonAsks } from '../components/Addons/AddonAsks';
import { usePatchAlone, usePillTransport } from './coreTransport';
import { playOrStop } from './playOrStop';
import { keepLast, keepLoop, keepSound } from './keepHeard';
import { hush } from './audition';
import { stopAllSound } from './stopAllSound';
import { bundleColour, bundleOutputs, cablesOf, joinOf, ropeKey, speaks } from './cables';
import { looseLines, spliceLines, throughOf } from './takeOut';
import { bundleAims, dropBundle, movable, ropeInHand } from './coreCables';
import { cableFeed } from './cableFeed';
import { corePortName } from './projection';
import { BundleHandle } from '../components/Nodes/BundleHandle';

export { openCoreMode, startCoreMode } from './coreGraph';
export { startWebCoreMode } from './web/webCoreMode';
export { allowWorkersThroughApp, followDesktopEngine } from './desktopEngine';
export { carryOldSongWhenLive } from './desktopOldSong';
export { tauriBridge } from './desktopBridge';
export { keepWindowPaper } from './windowPaper';

/** What the top pill, Space and Ctrl+. need of the patch's transport (`coreTransport.ts`). */
const transport = { usePillTransport, usePatchAlone, toggleCoreTransport: playOrStop, stopAllSound, hush };

/** The parts the always-loaded app shows on the core, handed over through `coreParts.ts`. */
export const CORE_PARTS = { CoreStatusHost, CoreFace, CoreDrivenList, CoreMakeDownstream, CoreNodePill, CoreWrittenSource, CoreLivePanel, CoreOutputs, CorePictureCard, CorePhotoCard, TrackFace, CoreLibraryHost, placeSound, keepLoop, keepLast, keepSound, dropTakeOnCanvas, dropFiles, AddonAsks, transport, cables: { cablesOf, ropeKey, throughOf, looseLines, spliceLines, bundleOutputs, bundleColour, bundleAims, dropBundle, movable, ropeInHand, cableFeed, joinOf, speaks, portName: corePortName, BundleHandle } };

export type CoreParts = typeof CORE_PARTS;
