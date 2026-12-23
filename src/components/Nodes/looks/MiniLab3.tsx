/**
 * The Arturia MiniLab 3 as PonderingBGI drew it from the real one: the body,
 * and what is printed on it. The controls on it are those of every device
 * (`DeviceFace.tsx`), where `midi/minilab3.ts` says they are; how they look on
 * this one is in `MiniLab3.css`.
 *
 * As on the unit, its screen shows the control a hand is on and where it
 * stands, and the number of the MIDI channel its keys send on is lit. While
 * its own arpeggiator plays, the screen says so and what switches it off: it
 * is easily switched on by accident, and then no two keys sound together.
 */

import { memo, useEffect, useRef } from 'react';
import { ARPEGGIO_RESTS_MS, followArpeggio } from '../../../midi/arpeggio';
import { HEIGHT, WIDTH } from '../../../midi/minilab3';
import { controlFor, controlName, nameMatches, readSource, type Control } from '../../../midi/devices';
import { onHeard } from '../../../midi/deviceStore';
import './MiniLab3.css';

const BUTTONS = ['Shift', 'Hold', 'Oct -', 'Oct +'];
const CHANNELS = Array.from({ length: 16 }, (_, i) => i + 1);
/** How long the screen shows a control after it was moved. */
const SHOWN_MS = 1400;
const ARPEGGIO = 'Arp on';

export const MiniLab3 = memo(function MiniLab3({ name, controls }: { name: string; controls: readonly Control[] }) {
    const screen = useRef<HTMLSpanElement>(null);
    const channels = useRef<HTMLSpanElement>(null);

    useEffect(() => {
        let rest: ReturnType<typeof setTimeout> | undefined;
        let arpeggioRests: ReturnType<typeof setTimeout> | undefined;
        let arpeggio = false;
        const isArpeggio = followArpeggio();
        const show = (text: string, value?: string) => {
            if (!screen.current) return;
            screen.current.textContent = text;
            if (value === undefined) delete screen.current.dataset.value;
            else screen.current.dataset.value = value;
            screen.current.classList.toggle('is-arpeggio', text === ARPEGGIO);
        };
        const showRest = () => {
            rest = undefined;
            if (arpeggio) show(ARPEGGIO, 'Shift+Pad 1');
            else show('Arturia');
        };
        const setArpeggio = (now: boolean) => {
            clearTimeout(arpeggioRests);
            if (now) arpeggioRests = setTimeout(() => setArpeggio(false), ARPEGGIO_RESTS_MS);
            if (now === arpeggio) return;
            arpeggio = now;
            // A control that was just moved is shown to its end.
            if (rest === undefined) showRest();
        };
        showRest();
        const stop = onHeard((port, heard) => {
            if (!nameMatches(name, port)) return;
            const control = controls[controlFor(controls, heard)];
            // Moved by octaves, the keys play notes that are not drawn.
            if (heard.what === 'note' && control?.[0] !== 'pad') {
                for (const [i, number] of [...channels.current?.children ?? []].entries()) number.classList.toggle('is-on', i + 1 === heard.channel);
                if (heard.raw) setArpeggio(isArpeggio(heard.number, heard.raw, performance.now()));
            }
            // An endless knob says no place; a pad let go has nothing more to say.
            if (!control || control[0] === 'keys' || readSource(control[2])?.steps || (control[0] === 'pad' && !heard.raw)) return;
            show(controlName(control), String(heard.raw));
            clearTimeout(rest);
            rest = setTimeout(showRest, SHOWN_MS);
        });
        return () => {
            stop();
            clearTimeout(rest);
            clearTimeout(arpeggioRests);
        };
    }, [name, controls]);

    return <div className="minilab3" style={{ width: WIDTH, height: HEIGHT }} aria-hidden="true">
        <div className="minilab3__buttons">{BUTTONS.map((label) => <span key={label} className="minilab3__button">{label}</span>)}</div>
        <span ref={screen} className="minilab3__screen">Arturia</span>
        {controls.filter(([type]) => type === 'knob' || type === 'fader').map(([type, label, source, x = 0, y = 0, w = 0, h = 0]) => /^\d$/.test(label)
            && <span key={source} className="minilab3__number" style={{ left: `${x + w / 2}%`, top: ((y + h) * WIDTH) / 100 + (type === 'knob' ? -4 : 5) }}>{label}</span>)}
        <span className="minilab3__logo">MINI<span>LAB</span> 3</span>
        <span className="minilab3__channels"><span>MIDI CH</span><span ref={channels}>{CHANNELS.map((n) => <span key={n} className={n === 1 ? 'is-on' : undefined}>{n}</span>)}</span></span>
        <span className="minilab3__maker">ARTURIA</span>
    </div>;
});
