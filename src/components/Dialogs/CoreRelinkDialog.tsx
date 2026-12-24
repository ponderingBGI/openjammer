/**
 * CoreRelinkDialog — the relink sheet on the core: the samples a served patch
 * plays whose bytes are not beside it (`missing blob:<hash>`), and the way
 * back to them.
 *
 * It stands beside the canvas, with two routes: point at one file per row,
 * or at a folder and let it match the rest by name (`core/coreRelink.ts`).
 * The same bytes are handed to the engine and change nothing in the patch;
 * another file takes the missing one's place where it was read, and that is a
 * step of undo, as a load on the node is.
 *
 * Files come through `<input type="file">`, not the File System Access
 * pickers, so the sheet works in the desktop app's webview and in every
 * browser.
 */

import { useCallback, useMemo, useRef, useState } from 'react';
import { Button, Callout, List, ListRow, PanelHeader } from '@openjammer/oj-ui';
import { Beside } from '../Beside/Beside';
import { useCoreRuntime } from '../../core/coreRuntime';
import { useCoreLive } from '../../core/coreLiveStore';
import type { MissingBlob } from '../../core/coreLive';
import { SOUND_ACCEPT } from '../../core/coreSamples';
import { PHOTO_ACCEPT } from '../../core/pictureRefs';
import { ScrollContainer } from '../common/ScrollContainer';
import { useCoreRelink } from './coreRelinkStore';
import './RelinkSamplesDialog.css';

/** What a missing sample was read by. */
function readBy({ readers, inSong }: MissingBlob): string {
    const by = [...(inSong ? ['in the song'] : []), ...(readers.length ? [`read by ${readers.join(', ')}`] : [])];
    return by.join(', ') || 'read by nothing now';
}

export function CoreRelinkDialog() {
    const open = useCoreRelink((state) => state.open);
    const close = useCoreRelink((state) => state.close);
    const missingMap = useCoreLive((state) => state.missing);
    const binding = useCoreRuntime((state) => state.binding);
    const [busy, setBusy] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [found, setFound] = useState(0);
    const fileRef = useRef<HTMLInputElement>(null);
    const folderRef = useRef<HTMLInputElement>(null);
    const target = useRef<MissingBlob | null>(null);

    const missing = useMemo(() => [...missingMap.values()], [missingMap]);

    const relink = useCallback(async (pairs: Array<[MissingBlob, [File, ...File[]]]>) => {
        if (!binding) return;
        const refused: string[] = [];
        try {
            const { relinkBlob } = await import('../../core/coreRelink');
            for (const [blob, files] of pairs) {
                setBusy(blob.hash);
                try {
                    const result = await relinkBlob(binding, blob, files);
                    if (result.how === 'refused') refused.push(`${result.file}: ${result.why}`);
                    else setFound((n) => n + 1);
                } catch (err) {
                    // A file that cannot be read (a cut-off WAV) is said; the next one is still tried.
                    refused.push(`${files[0].name}: ${err instanceof Error ? err.message : String(err)}`);
                }
            }
        } finally {
            setBusy(null);
            setError(refused.length ? refused.join(' ') : null);
        }
    }, [binding]);

    const pickFolder = useCallback(async (files: File[]) => {
        const { filesFor } = await import('../../core/coreRelink');
        const pairs = missing.flatMap((blob) => {
            const [first, ...rest] = filesFor(blob, files);
            return first ? [[blob, [first, ...rest]] as [MissingBlob, [File, ...File[]]]] : [];
        });
        if (pairs.length === 0) {
            setError('Nothing in that folder matches these names.');
            return;
        }
        await relink(pairs);
    }, [missing, relink]);

    if (!open) return null;
    const remaining = missing.length;

    return (
        <Beside label="Missing samples" size="form" onClose={close}>
            <PanelHeader title="Missing samples" onClose={close} />
            <ScrollContainer mode="dropdown" className="oj-beside__body relink-dialog-body">
                {error && <Callout variant="danger" className="relink-banner">{error}</Callout>}
                {remaining === 0 ? (
                    <Callout variant="success" className="relink-banner">
                        {found > 0 ? 'Every sample is linked again.' : 'Every sample the patch plays is beside it.'}
                    </Callout>
                ) : (
                    <>
                        <Callout variant="info" className="relink-banner">
                            {remaining} sample{remaining === 1 ? '' : 's'} the patch plays {remaining === 1 ? 'is' : 'are'} not beside it, so {remaining === 1 ? 'its node is' : 'their nodes are'} silent. Point at the folder {remaining === 1 ? 'it is' : 'they are'} in, or at {remaining === 1 ? 'the file' : 'each file'}. The same file plays at once; another file takes its place, and Ctrl+Z takes that back.
                        </Callout>
                        <List aria-label="Missing samples" className="relink-samples-list">
                            {missing.map((blob) => (
                                <ListRow
                                    key={blob.hash}
                                    actions={
                                        <Button
                                            onClick={() => {
                                                target.current = blob;
                                                fileRef.current?.click();
                                            }}
                                            loading={busy === blob.hash}
                                            disabled={busy !== null || !binding}
                                        >
                                            Browse...
                                        </Button>
                                    }
                                >
                                    <span className="relink-sample-info">
                                        <span className="relink-sample-name">{blob.name || `${blob.hash.slice(0, 12)}…`}</span>
                                        <span className="relink-sample-path">{readBy(blob)}</span>
                                    </span>
                                </ListRow>
                            ))}
                        </List>
                        <div className="relink-actions">
                            <Button variant="primary" onClick={() => folderRef.current?.click()} disabled={busy !== null || !binding}>
                                Search a folder by name
                            </Button>
                        </div>
                    </>
                )}
            </ScrollContainer>
            <footer className="relink-dialog-footer">
                <Button onClick={close} disabled={busy !== null} data-autofocus="true">
                    {remaining === 0 ? 'Done' : 'Close'}
                </Button>
            </footer>
            <input
                ref={fileRef}
                type="file"
                accept={`${SOUND_ACCEPT},${PHOTO_ACCEPT}`}
                className="file-input-hidden"
                data-core-relink-file=""
                onChange={(event) => {
                    const file = event.target.files?.[0];
                    const blob = target.current;
                    event.target.value = '';
                    if (file && blob) void relink([[blob, [file]]]);
                }}
            />
            <input
                ref={folderRef}
                type="file"
                multiple
                className="file-input-hidden"
                data-core-relink-folder=""
                {...{ webkitdirectory: '' }}
                onChange={(event) => {
                    const files = [...(event.target.files ?? [])];
                    event.target.value = '';
                    if (files.length) void pickFolder(files);
                }}
            />
        </Beside>
    );
}
