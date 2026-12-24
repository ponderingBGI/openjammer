import { expect, it } from 'vitest';
import { latencyDocsUrl } from '../latencyDocs';

it('opens the page at this computer\'s system', () => {
    const at = (platform: string, userAgent = '') => latencyDocsUrl({ platform, userAgent }).split('#')[1];
    expect(at('Win32')).toBe('on-windows');
    expect(at('MacIntel')).toBe('on-macos');
    expect(at('Linux x86_64')).toBe('on-linux');
    // "Darwin" ends in "win" and is a Mac's.
    expect(at('', 'Darwin Macintosh')).toBe('on-macos');
    expect(at('')).toBe('lower-your-latency');
});
