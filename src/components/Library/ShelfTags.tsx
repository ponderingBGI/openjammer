/** What makes the list shorter by a press: the searches that are kept, the folders, and the tags that fit what is shown. */

import { useState, type DragEvent } from 'react';
import { Chip, IconButton, IconFolder, IconKeep } from '@openjammer/oj-ui';
import { whenKept } from '../../core/keptDrag';
import { BLOB_DRAG_TYPE } from '../../core/nodeKeys';
import { takesSounds, type Folder } from '../../store/folderStore';
import { keyOf, type TagChoice } from './shelf';

interface ShelfTagsProps {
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

export function ShelfTags({ searches, pressed, tags, folders, onSearch, onTag, onTakeOff, onKeep }: ShelfTagsProps) {
    if (!searches.length && !tags.length) return null;
    return <div className="sound-shelf__tags" role="group" aria-label="Tags">
        {searches.map((words) => <button key={words} type="button" className="sound-shelf__tag" aria-pressed={words === pressed} onClick={() => onSearch(words)}>
            <Chip pressed={words === pressed} glyph={<IconKeep size={11} />}>{words.replaceAll('#', '')}</Chip>
        </button>)}
        {tags.map((tag) => {
            const folder = folders.find(({ name }) => keyOf(name) === tag.key);
            return folder
                ? <FolderTag key={tag.key} tag={tag} folder={folder} onTag={onTag} onTakeOff={onTakeOff} onKeep={onKeep} />
                : <button key={tag.key} type="button" className="sound-shelf__tag" aria-pressed={tag.pressed} onClick={() => onTag(tag.key)}><Chip pressed={tag.pressed}>{tag.name}</Chip></button>;
        })}
    </div>;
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
