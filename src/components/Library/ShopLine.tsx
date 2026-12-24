/** Where a song that is not here can be bought, in a line under the list. */

import { Button } from '@openjammer/oj-ui';
import { openExternal } from '../../ai/tauri';
import { HINTS } from '../../hints';
import type { ListedSong } from '../../songs/listed';
import { shopsOf } from '../../songs/shops';

export function ShopLine({ song }: { song: ListedSong }) {
    return <div className="sound-shelf__licence">
        <span className="sound-shelf__terms">Buy it</span>
        {shopsOf(song).map(({ name, url }) => <Button key={name} variant="link" hint={HINTS.shop} onClick={() => void openExternal(url)}>{name}</Button>)}
    </div>;
}
