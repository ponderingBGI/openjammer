/** What makes the list shorter by a press: the searches that are kept, the folders, and the tags that fit what is shown. */

import { memo, useMemo, useState, type DragEvent } from 'react';
import { Chip, Hint, IconButton, IconFolder, IconKeep, IconList } from '@openjammer/oj-ui';
import { HINTS } from '../../hints';
import { whenKept } from '../../core/keptDrag';
import { BLOB_DRAG_TYPE } from '../../core/nodeKeys';
import { takesSounds, type Folder } from '../../store/folderStore';
import type { KeptList } from '../../store/listStore';
import { keyOf, type TagChoice } from './shelf';

/** The lists of songs to press, and the one that is open, with how much of it is here. */
interface ShelfLists {
    lists: readonly KeptList[];
    open: { list: KeptList; here: number; lacking: number; only: boolean } | null;
    onList: (id: string | null) => void;
    onLacking: (only: boolean) => void;
    onRemoveList: (list: KeptList) => void;
}

interface ShelfTagsProps extends ShelfLists {
    /** The kept searches to press, and the one that is pressed. */
    searches: readonly string[];
    pressed: string | null;
    tags: readonly TagChoice[];
    folders: readonly Folder[];
    onSearch: (words: string) => void;
    onTag: (key: string) => void;
    onTakeOff: (folder: Folder) => void;
    /** A sound of the project was let go on a folder. */
    onKeep: (folder: Folder, constant: string) => void;
}

export const ShelfTags = memo(function ShelfTags({ searches, pressed, tags, folders, onSearch, onTag, onTakeOff, onKeep, ...lists }: ShelfTagsProps) {
    const folderByKey = useMemo(() => {
        const map = new Map<string, Folder>();
        for (let i = 0; i < folders.length; i++) {
            const folder = folders[i]!;
            const key = keyOf(folder.name);
            if (!map.has(key)) map.set(key, folder);
        }
        return map;
    }, [folders]);
    if (!searches.length && !tags.length && !lists.lists.length && !lists.open) return null;
    return <div className="sound-shelf__tags" role="group" aria-label="Tags">
        <ListTags {...lists} />
        {searches.map((words) => <button key={words} type="button" className="sound-shelf__tag" aria-pressed={words === pressed} onClick={() => onSearch(words)}>
            <Chip pressed={words === pressed} glyph={<IconKeep size={11} />}>{words.replaceAll('#', '')}</Chip>
        </button>)}
        {tags.map((tag) => {
            const folder = folderByKey.get(tag.key);
            return folder
                ? <FolderTag key={tag.key} tag={tag} folder={folder} onTag={onTag} onTakeOff={onTakeOff} onKeep={onKeep} />
                : <button key={tag.key} type="button" className="sound-shelf__tag" aria-pressed={tag.pressed} onClick={() => onTag(tag.key)}><Chip pressed={tag.pressed}>{tag.name}</Chip></button>;
        })}
    </div>;
});

/** The lists. The open one stands alone, with what it lacks beside it, and can be taken away. */
function ListTags({ lists, open, onList, onLacking, onRemoveList }: ShelfLists) {
    if (!open) {
        return lists.map(({ id, name }) => <Hint key={id} {...HINTS.songList} describe={false}><button type="button" className="sound-shelf__tag" aria-pressed={false} onClick={() => onList(id)}>
            <Chip glyph={<IconList size={12} />}>{name}</Chip>
        </button></Hint>);
    }
    const { list, here, lacking, only } = open;
    return <>
        <span className="sound-shelf__folder">
            <button type="button" className="sound-shelf__tag" aria-pressed onClick={() => onList(null)}><Chip pressed glyph={<IconList size={12} />} count={here + lacking}>{list.name}</Chip></button>
            <IconButton className="sound-shelf__off" label={`Take ${list.name} off the shelf`} hint="Take off the shelf" icon={<span className="sound-shelf__plus" aria-hidden="true">−</span>} onClick={() => onRemoveList(list)} />
        </span>
        {lacking > 0 && here > 0 && <Hint {...HINTS.songsLacking} describe={false}><button type="button" className="sound-shelf__tag" aria-pressed={only} onClick={() => onLacking(!only)}><Chip pressed={only} count={lacking}>not here</Chip></button></Hint>}
    </>;
}

/** A folder: pressed, it can be taken off the shelf; a sound of the project let go on it is kept in it. */
function FolderTag({ tag, folder, onTag, onTakeOff, onKeep }: { tag: TagChoice; folder: Folder } & Pick<ShelfTagsProps, 'onTag' | 'onTakeOff' | 'onKeep'>) {
    const [over, setOver] = useState(false);
    const takes = (event: DragEvent) => takesSounds(folder) && event.dataTransfer.types.includes(BLOB_DRAG_TYPE);
    return <span
        className={`sound-shelf__folder${over ? ' is-drop-target' : ''}`}
        onDragOver={(event) => {
            if (!takes(event)) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = 'copy';
            setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(event) => {
            if (!takes(event)) return;
            event.preventDefault();
            setOver(false);
            const constant = event.dataTransfer.getData(BLOB_DRAG_TYPE);
            if (constant) whenKept(constant, (kept) => onKeep(folder, kept));
        }}
    >
        <button type="button" className="sound-shelf__tag" aria-pressed={tag.pressed} onClick={() => onTag(tag.key)}>
            <Chip pressed={tag.pressed} glyph={<IconFolder size={12} />}>{tag.name}</Chip>
        </button>
        {tag.pressed && <IconButton className="sound-shelf__off" label={`Take ${folder.name} off the shelf`} hint="Take off the shelf" icon={<span className="sound-shelf__plus" aria-hidden="true">−</span>} onClick={() => onTakeOff(folder)} />}
    </span>;
}
