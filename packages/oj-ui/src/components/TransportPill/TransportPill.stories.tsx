import { useState } from 'react';
import type { Story } from '@ladle/react';
import { TransportPill } from './TransportPill';

export default { title: 'Composites/TransportPill' };

const stage: React.CSSProperties = {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-xl)',
    alignItems: 'flex-start',
    padding: 'var(--space-lg)',
};

/** The full song transport: every part present. */
export const Song: Story = () => {
    const [playing, setPlaying] = useState(false);
    const [tempo, setTempo] = useState(120);
    const [loop, setLoop] = useState(true);
    const [click, setClick] = useState(false);
    const [countIn, setCountIn] = useState<0 | 1 | 2>(0);
    const [recording, setRecording] = useState(false);
    return (
        <div style={stage}>
            <TransportPill
                playing={playing}
                onPlayToggle={() => setPlaying((p) => !p)}
                record={{ recording, onToggle: () => setRecording((r) => !r) }}
                position={{ display: playing ? '3.2' : '1.1', onSeek: () => undefined }}
                tempo={{ value: tempo, onCommit: setTempo }}
                loop={{ on: loop, onToggle: () => setLoop((l) => !l) }}
                metronome={{ on: click, countInBars: countIn, onToggle: () => setClick((c) => !c), onCountIn: setCountIn }}
                hint="space"
            />
        </div>
    );
};

/** A bare canvas: the transport of the song that Play will start, at bar 1 and 120. */
export const CanvasWithoutASong: Story = () => {
    const [playing, setPlaying] = useState(false);
    return (
        <div style={stage}>
            <TransportPill
                playing={playing}
                onPlayToggle={() => setPlaying((p) => !p)}
                position={{ display: '1.1' }}
                tempo={{ value: 120, onCommit: () => undefined }}
                hint="space"
            />
        </div>
    );
};
CanvasWithoutASong.storyName = 'Canvas without a song';

/** Nothing is armed — the record button says so instead of shrugging. */
export const RecordDisabled: Story = () => (
    <div style={stage}>
        <TransportPill
            playing={false}
            onPlayToggle={() => undefined}
            record={{ recording: false, disabled: true, disabledReason: 'Arm a track first', onToggle: () => undefined }}
            position={{ display: '1.1' }}
            tempo={{ value: 96, onCommit: () => undefined }}
            hint="space"
        />
    </div>
);
RecordDisabled.storyName = 'Record disabled';

export const Recording: Story = () => (
    <div style={stage}>
        <TransportPill
            playing
            onPlayToggle={() => undefined}
            record={{ recording: true, onToggle: () => undefined }}
            position={{ display: '5.3' }}
            tempo={{ value: 96, onCommit: () => undefined }}
            loop={{ on: false, onToggle: () => undefined }}
            metronome={{ on: true, countInBars: 2, onToggle: () => undefined, onCountIn: () => undefined }}
            hint="space"
        />
    </div>
);
