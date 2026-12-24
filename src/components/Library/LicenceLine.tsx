/** What the artist of a free song asks for and does not allow, in a line under the list. */

import { Button } from '@openjammer/oj-ui';
import { openExternal } from '../../ai/tauri';
import { HINTS } from '../../hints';
import type { Licence } from '../../songs/licence';

export function LicenceLine({ artist, licence, from }: { artist?: string; licence: Licence; from?: string }) {
    const { credit, paid, change, name, url } = licence;
    const says = [credit && `Credit ${artist ?? 'the artist'}`, !paid && 'no paid shows', !change && 'no remixes'].filter(Boolean).join(', ');
    return <div className="sound-shelf__licence">
        <span className="sound-shelf__terms">{says ? says[0]!.toUpperCase() + says.slice(1) : 'Play it anywhere'}</span>
        <Button variant="link" hint={HINTS.licence} onClick={() => void openExternal(url)}>{name}</Button>
        {from && <Button variant="link" hint="Its page on the web" onClick={() => void openExternal(from)}>Page</Button>}
    </div>;
}
