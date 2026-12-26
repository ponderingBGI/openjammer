/** Talking: the microphone is open while `talking`, and what was said is handed over right after. */

import { useEffect, useRef, useState } from 'react';
import { listen, whyNoMicrophone, type Listening } from '../../ai/voice/microphone';
import { liveEar } from '../../ai/voice/ear';
import { prepareToRecognise } from '../../ai/voice/recognise';

interface Voice {
    /** How loud the person is, 0 to 1; null while nobody listens. */
    level: (() => number) | null;
    /** Why nobody listens. */
    deaf: string;
}

const SILENT: Voice = { level: null, deaf: '' };

export function useVoice(talking: boolean, onSaid: (sound: Float32Array<ArrayBuffer>, words?: Promise<string | null>) => void): Voice {
    const [voice, setVoice] = useState(SILENT);
    const said = useRef(onSaid);
    useEffect(() => {
        said.current = onSaid;
    });
    // Before the one below: a field that is gone sends nothing.
    const gone = useRef(false);
    useEffect(() => {
        gone.current = false;
        return () => {
            gone.current = true;
        };
    }, []);

    useEffect(() => {
        if (!talking) return;
        let listening: Listening | undefined;
        let over = false;
        const ear = liveEar();
        listen(ear?.hear).then(
            (now) => {
                // They let go while they were still asked for the microphone.
                if (over) return now.cancel();
                listening = now;
                if (!ear) prepareToRecognise();
                setVoice({ level: now.level, deaf: '' });
            },
            (error: unknown) => !gone.current && setVoice({ level: null, deaf: whyNoMicrophone(error) }),
        );
        return () => {
            over = true;
            if (gone.current) {
                void ear?.stop();
                return listening?.cancel();
            }
            void listening?.stop().catch(() => null).then((sound) => {
                const words = ear?.stop();
                if (gone.current) return;
                setVoice(SILENT);
                if (sound) said.current(sound, words);
            });
        };
    }, [talking]);

    return voice;
}
