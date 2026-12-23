/**
 * Everything that runs only on the core (`?core=1`), as one chunk `main.tsx`
 * loads with `import()` when the switch is on: the session and its graph
 * binding, the interface parts only a served patch shows (its library, and
 * the MIDI devices the engine opens), and the top pill's
 * hold on the patch's transport. A page without the switch never downloads
 * any of it.
 */

import { CoreStatusHost } from '../components/CoreStatus/CoreStatusHost';
import { CoreDrivenList, CoreFace, CoreMakeDownstream } from '../components/Nodes/CoreFace';
import { CoreLivePanel } from '../components/Nodes/CoreLiveFaces';
import { CoreOutputs } from '../components/Nodes/CoreOutputs';
import { CorePictureCard } from '../components/Nodes/CorePictureCard';
import { CorePhotoCard } from '../components/Nodes/CorePhotoCard';
import { CoreNodePill, CoreWrittenSource } from '../components/Nodes/CoreWritten';
import { CoreLibraryHost } from '../components/Library/CoreLibraryPanel';
import { CoreMIDIHost } from '../components/MIDI/CoreMIDIHost';
import { dropOnCanvas } from './coreLibrary';
import { dropTakeOnCanvas } from './corePhotos';
import { dropFiles } from './dropFiles';
import { AddonAsks } from '../components/Addons/AddonAsks';
import { toggleCoreTransport, usePatchAlone, usePillTransport } from './coreTransport';
import { bundleColour, bundleOutputs, cablesOf, joinOf, speaks } from './cables';
import { dropBundle, movable, ropeInHand } from './coreCables';
import { cableFeed } from './cableFeed';
import { corePortName } from './projection';
import { BundleHandle } from '../components/Nodes/BundleHandle';

export { openCoreMode, startCoreMode } from './coreGraph';
export { startWebCoreMode } from './web/webCoreMode';
export { allowWorkersThroughApp, followDesktopEngine } from './desktopEngine';
export { carryOldSongWhenLive } from './desktopOldSong';
export { tauriBridge } from './desktopBridge';

/** What the top pill and Space need of the patch's transport (`coreTransport.ts`). */
const transport = { usePillTransport, usePatchAlone, toggleCoreTransport };

/** The parts the always-loaded app shows on the core, handed over through `coreParts.ts`. */
export const CORE_PARTS = { CoreStatusHost, CoreFace, CoreDrivenList, CoreMakeDownstream, CoreNodePill, CoreWrittenSource, CoreLivePanel, CoreOutputs, CorePictureCard, CorePhotoCard, CoreLibraryHost, CoreMIDIHost, dropOnCanvas, dropTakeOnCanvas, dropFiles, AddonAsks, transport, cables: { cablesOf, bundleOutputs, bundleColour, dropBundle, movable, ropeInHand, cableFeed, joinOf, speaks, portName: corePortName, BundleHandle } };

export type CoreParts = typeof CORE_PARTS;
