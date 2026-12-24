/**
 * A song that is not open, as it looks when it is: its cards with their
 * cables where they stand, and its tracks where the timeline is. It is drawn
 * as large as life and made small whole, so that going in is one zoom to
 * what is there then.
 */

import { memo, useMemo, type CSSProperties } from 'react';
import type { CardLook, SongLook } from '../../core/sheetLook';
import { arrangementLengthTicks, timebase } from '../../song/time';
import type { Arrangement } from '../../song/types';
import { canvasCovered, wholeView } from '../../store/canvasStore';
import { LANE_HEIGHT } from '../../store/trackLaneViewStore';
import { css } from '../Canvas/camera';
import { ClipPicture } from '../Arrangement/ClipPicture';
import { FIRST_BARS } from '../Arrangement/geometry';
import { KindToy } from '../Nodes/drawn/KindToy';
import { trackTint } from '../Arrangement/trackTint';

/** How wide a lane's head is, how high the ruler, and how high a clip stands in its lane. */
const [HEAD, RULER, CLIP] = [148, 28, LANE_HEIGHT - 9];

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

/** Its tracks as the timeline opens on them: from the first bar to the last. */
function Tracks({ song, width, height }: { song: Arrangement | null; width: number; height: number }) {
    const time = timebase(song ?? { tempoBpm: 120 });
    const field = width - HEAD;
    const pxPerTick = Math.min(field / (FIRST_BARS * time.ticksPerBar), song ? (field * 0.95) / arrangementLengthTicks(song) : Infinity);
    const inSight = Math.max(0, Math.ceil((height - RULER) / LANE_HEIGHT));
    return (
        <span className="song-picture__tracks" style={{ height, '--bar': `${pxPerTick * time.ticksPerBar}px` } as CSSProperties}>
            {song?.tracks.filter((track) => !track.aside).slice(0, inSight).map((track) => (
                <span key={track.id ?? track.ref} className={`song-picture__track${track.mute ? ' is-muted' : ''}`} style={{ '--track-tint': trackTint(track) } as CSSProperties}>
                    <span className="song-picture__head">{track.name}</span>
                    <span className="song-picture__lane">
                        {track.clips.map((clip) => {
                            const source = song.sources?.[clip.sourceId];
                            const long = Math.max(1, clip.lengthTick * pxPerTick);
                            return (
                                <span key={clip.id ?? clip.startTick} className="song-picture__clip" style={{ left: clip.startTick * pxPerTick, width: long }}>
                                    {source && <ClipPicture clip={clip} source={source} width={long} height={CLIP} part={{ left: 0, width: long }} above={4} named={false} timebase={time} name={track.name ?? ''} />}
                                </span>
                            );
                        })}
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
            {bottom > 0 && <Tracks song={look.song} width={view.width} height={bottom} />}
        </span>
    );
});
