/**
 * Where the low-latency guide sends people for the explanations: the docs
 * site's "Audio setup & latency" page (apps/docs), served on GitHub Pages for
 * the desktop app and the browser alike.
 */

import type { Platform } from '../../../utils/audioLatencyTests';

/** The docs page that explains it all; it is live for the desktop app and the browser alike. */
export const LOW_LATENCY_DOCS = 'https://ponderingbgi.github.io/openjammer/play/audio-and-latency/';

/** The section of {@link LOW_LATENCY_DOCS} for this computer's system. */
export function lowLatencyDocsUrl(platform: Platform): string {
  const section = platform === 'windows' ? 'on-windows' : platform === 'mac' ? 'on-macos' : platform === 'linux' ? 'on-linux' : 'lower-your-latency';
  return `${LOW_LATENCY_DOCS}#${section}`;
}
