/** Where a song that is not here can be bought, in a line under the list: from the artist first, where their own shop is known. */

import { useEffect, useState } from 'react';
import { Button, IconHeart } from '@openjammer/oj-ui';
import { openExternal } from '../../ai/tauri';
import { HINTS } from '../../hints';
import type { ListedSong } from '../../songs/listed';
import { findOwnShop, shopsOf } from '../../songs/shops';

/** Who walks along a list asks for none of it: only a song that stays chosen so long, in milliseconds, is looked for. */
const STAYS = 500;

export function ShopLine({ song }: { song: ListedSong }) {
    const [, found] = useState(0);
    const { artist, title } = song;
    useEffect(() => {
        let gone = false;
        const timer = setTimeout(() => {
            void findOwnShop({ artist, title }).then((known) => { if (known && !gone) found((n) => n + 1); });
        }, STAYS);
        return () => {
            gone = true;
            clearTimeout(timer);
        };
    }, [artist, title]);
    return <div className="sound-shelf__licence is-shops">
        <span className="sound-shelf__terms">Buy it</span>
        {shopsOf(song).map(({ name, url, own }) => <Button key={name} variant="link" className={own && 'is-own'} hint={own ? HINTS.shopOwn : HINTS.shop} onClick={() => void openExternal(url)}>{own && <IconHeart size={13} />}<span>{name}</span></Button>)}
    </div>;
}
