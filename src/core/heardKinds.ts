/** How an instrument sounds before it is there: a short phrase that was rendered of each (`scripts/hear-instruments.ts`). */

import { hearAddress } from './audition';
import { recordedOf } from './recorded';

/** What the phrase of a kind is known by while it is heard; undefined where it has none. */
export const phraseId = (kind: string | undefined): string | undefined => (recordedOf(kind) ? `phrase:${kind}` : undefined);

/** Play it. False when it cannot be had. */
export const hearKind = (kind: string): Promise<boolean> => hearAddress(phraseId(kind)!, `${import.meta.env.BASE_URL ?? '/'}heard/${kind}.ogg`);
