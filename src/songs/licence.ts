/**
 * What a song's licence lets a person do with it, read from the address of the
 * licence: those of Creative Commons and the public domain. Any other licence
 * is not understood, and a song with one is offered to nobody.
 */

export interface Licence {
    /** `CC BY-SA 4.0`, as it is written beside a song. */
    name: string;
    /** Where it can be read. */
    url: string;
    /** Whoever made the song has to be named. */
    credit: boolean;
    /** It may be played where money is made with it: at a paid show. */
    paid: boolean;
    /** It may be changed: cut up, sampled, mixed into something new. */
    change: boolean;
}

const HOSTS = /^(www\.)?creativecommons\.org$/;

/** Read the address of a licence. Null when it is none that is understood. */
export function readLicence(address: string | undefined): Licence | null {
    if (!address || !URL.canParse(address.trim())) return null;
    const { protocol, host, pathname } = new URL(address.trim());
    if (!/^https?:$/.test(protocol) || !HOSTS.test(host)) return null;
    const url = `https://creativecommons.org${pathname.replace(/(deed|legalcode)(\.\w+)?\/?$/, '')}`;
    const free = { url, credit: false, paid: true, change: true };
    if (/^\/publicdomain\/zero\//.test(pathname)) return { ...free, name: 'CC0' };
    if (/^\/(publicdomain\/mark|licenses\/publicdomain)\b/.test(pathname)) return { ...free, name: 'Public domain' };
    const [, terms, version] = /^\/licenses\/([a-z-]+)\/(\d\.\d)\b/.exec(pathname) ?? [];
    const has = new Set(terms?.split('-'));
    // The oldest ones, such as `sa` alone, ask for no name.
    if (!has.size || [...has].some((term) => !['by', 'nc', 'nd', 'sa'].includes(term))) return null;
    return { url, name: `CC ${terms!.toUpperCase()} ${version}`, credit: has.has('by'), paid: !has.has('nc'), change: !has.has('nd') };
}

/** What a licence does not allow, in the fewest words; null when it allows all a set needs. */
export function mayNot({ paid, change }: Licence): string | null {
    if (!paid) return 'No paid shows';
    return change ? null : 'No remixes';
}
