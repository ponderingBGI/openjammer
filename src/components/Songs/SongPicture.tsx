/**
 * A song that is not open, as it looks when it is: its cards with their
 * cables where they stand, and its tracks where the timeline is. It is drawn
 * as large as life and made small whole, so that going in is one zoom to
 * what is there then.
 */

import { memo, useMemo, type CSSProperties } from 'react';
import type { CardLook, SongLook } from '../../core/sheetLook';
import type { ArrangementTrack } from '../../song/types';
import { canvasCovered, wholeView } from '../../store/canvasStore';
import { css } from '../Canvas/camera';
import { KindToy } from '../Nodes/drawn/KindToy';
import { trackTint } from '../Arrangement/trackTint';

function boundsOf(cards: readonly CardLook[]) {
    const left = Math.min(...cards.map(({ x }) => x));
    const top = Math.min(...cards.map(({ y }) => y));
    const right = Math.max(...cards.map(({ x, width }) => x + width));
    const bottom = Math.max(...cards.map(({ y, height }) => y + height));
    return { x: left, y: top, width: right - left, height: bottom - top, centerX: (left + right) / 2, centerY: (top + bottom) / 2 };
}

/** A cable from the upper right of one card to the upper left of the other, where the first sockets are. */
function cable(from: CardLook, to: CardLook): string {
    const [x1, y1, x2, y2] = [from.x + from.width - 20, from.y + 62, to.x + 20, to.y + 62];
    const reach = Math.max(30, Math.abs(x2 - x1) / 2);
    return `M${x1} ${y1}C${x1 + reach} ${y1} ${x2 - reach} ${y2} ${x2} ${y2}`;
}

/** The whole song on the width of the window: longer than that it is seen only here. */
function Tracks({ tracks, height }: { tracks: readonly ArrangementTrack[]; height: number }) {
    const played = tracks.filter((track) => track.clips.length > 0);
    const length = Math.max(1, ...played.flatMap((track) => track.clips.map((clip) => clip.startTick + clip.lengthTick)));
    const part = (ticks: number) => `${(100 * ticks) / length}%`;
    return (
        <span className="song-picture__tracks" style={{ height }}>
            {played.map((track) => (
                <span key={track.id ?? track.ref} className={`song-picture__track${track.mute ? ' is-muted' : ''}`} style={{ '--track-tint': trackTint(track) } as CSSProperties}>
                    <span className="song-picture__head">{track.name}</span>
                    <span className="song-picture__lane">
                        {track.clips.map((clip) => <span key={clip.id ?? clip.startTick} style={{ left: part(clip.startTick), width: part(clip.lengthTick) }} />)}
                    </span>
                </span>
            ))}
        </span>
    );
}

export const SongPicture = memo(function SongPicture({ look, width, view }: {
    look: SongLook;
    /** How wide it is shown, and the window it stands for. */
    width: number;
    view: { width: number; height: number };
}) {
    const at = useMemo(() => new Map(look.cards.map((card) => [card.id, card])), [look]);
    const seen = look.cards.length > 0 ? wholeView(boundsOf(look.cards), view.width, view.height) : null;
    const { bottom } = canvasCovered();
    return (
        <span className="song-picture" style={{ width: view.width, height: view.height, transform: `scale(${width / view.width})` }} aria-hidden="true">
            {seen && (
                <span className="song-picture__world" style={{ transform: css({ ...seen.pan, k: seen.zoom }) }}>
                    {look.cards.map(({ id, name, kind, x, y, width: wide, height: high }) => (
                        <span key={id} className="song-picture__card" style={{ left: x, top: y, width: wide, height: high }}>
                            <span className="song-picture__name">{name}</span>
                            <span className="song-picture__toy"><KindToy kind={kind} /></span>
                        </span>
                    ))}
                    <svg className="song-picture__cables" width="1" height="1">
                        {look.cables.map(({ id, from, to, sound }) => {
                            const [start, end] = [at.get(from), at.get(to)];
                            return start && end && <path key={id} className={sound ? 'is-sound' : undefined} d={cable(start, end)} />;
                        })}
                    </svg>
                </span>
            )}
            {bottom > 0 && <Tracks tracks={look.tracks} height={bottom} />}
        </span>
    );
});
