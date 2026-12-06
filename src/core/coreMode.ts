/**
 * Everything that runs only on the core (`?core=1`), as one chunk `main.tsx`
 * loads with `import()` when the switch is on: the session and its graph
 * binding, and the interface parts only a served patch shows. A page without
 * the switch never downloads any of it.
 */

import { CoreStatusHost } from '../components/CoreStatus/CoreStatusHost';
import { CoreDrivenList, CoreFace } from '../components/Nodes/CoreFace';
import { CoreLivePanel } from '../components/Nodes/CoreLiveFaces';
import { CoreOutputs } from '../components/Nodes/CoreOutputs';

export { startCoreMode } from './coreGraph';

/** The parts the always-loaded app shows on the core, handed over through `coreParts.ts`. */
export const CORE_PARTS = { CoreStatusHost, CoreFace, CoreDrivenList, CoreLivePanel, CoreOutputs };

export type CoreParts = typeof CORE_PARTS;
