/** Talking: the microphone is open while `talking`, and what was said is handed over right after. */

import { useEffect, useRef, useState } from 'react';
import { listen, whyNoMicrophone, type Listening } from '../../ai/voice/microphone';
import { prepareToRecognise } from '../../ai/voice/recognise';

interface Voice {
    /** How loud the person is, 0 to 1; null while nobody listens. */
    level: (() => number) | null;
    /** Why nobody listens. */
    deaf: string;
}

const SILENT: Voice = { level: null, deaf: '' };

export function useVoice(talking: boolean, onSaid: (sound: Float32Array<ArrayBuffer>) => void): Voice {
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
        listen().then(
            (now) => {
                // They let go while they were still asked for the microphone.
                if (over) return now.cancel();
                listening = now;
                prepareToRecognise();
                setVoice({ level: now.level, deaf: '' });
            },
            (error: unknown) => !gone.current && setVoice({ level: null, deaf: whyNoMicrophone(error) }),
        );
        return () => {
            over = true;
            if (gone.current) return listening?.cancel();
            void listening?.stop().catch(() => null).then((sound) => {
                if (gone.current) return;
                setVoice(SILENT);
                if (sound) said.current(sound);
            });
        };
    }, [talking]);

    return voice;
}
