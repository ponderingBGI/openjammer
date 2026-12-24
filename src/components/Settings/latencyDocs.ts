/**
 * Where the settings send people for how to lower the delay: the docs site's
 * "Audio setup & latency" page (apps/docs), served on GitHub Pages for the
 * desktop app and the browser alike, at the section for this computer's system.
 */

const PAGE = 'https://ponderingbgi.github.io/openjammer/play/audio-and-latency/';

export function latencyDocsUrl({ platform, userAgent }: Pick<Navigator, 'platform' | 'userAgent'> = navigator): string {
    const system = `${platform} ${userAgent}`;
    const section = /\bwin/i.test(system) ? 'on-windows' : /mac/i.test(system) ? 'on-macos' : /linux/i.test(system) ? 'on-linux' : 'lower-your-latency';
    return `${PAGE}#${section}`;
}
