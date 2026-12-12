/** Never open a saved project on a page intended for this embed, even for an untrusted embedder. */
export function pictureEmbed(search: string): boolean {
    const q = new URLSearchParams(search);
    return q.get('embed') === 'lycatra' && q.get('core') === 'web' && q.get('chrome') === '0' && q.get('view') === 'canvas';
}
