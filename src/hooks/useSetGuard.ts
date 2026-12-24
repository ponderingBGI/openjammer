import { useEffect } from 'react';
import { toast } from 'sonner';
import type { CoreAudio } from '../core/coreLive';
import { useCoreLive } from '../core/coreLiveStore';
import { inDesktopCore } from '../core/coreSwitch';
import { tauriBridge, type DesktopBridge } from '../core/desktopBridge';

/** Said at most this often: the app takes it as playing for 12 s. */
const SAY_EVERY_MS = 4000;

const plays = (audio: CoreAudio | null) => audio !== null && (audio.sounding === true || (audio.recording ?? 0) > 0 || (audio.rolling ?? 0) > 0);

/**
 * A set is not ended by the computer going to sleep or by a window closed by
 * accident: the desktop app is told while something plays, and says when it
 * held a close back (`awake.rs`).
 */
export function useSetGuard(bridge: DesktopBridge | null = inDesktopCore() ? tauriBridge() : null): void {
    useEffect(() => {
        if (!bridge) return undefined;
        let said = -Infinity;
        const tell = (audio: CoreAudio | null) => {
            const playing = plays(audio);
            // Nothing known of the sound is no word that it stopped: the engine may be on its way back.
            if (playing ? performance.now() - said < SAY_EVERY_MS : !audio || said === -Infinity) return;
            said = playing ? performance.now() : -Infinity;
            // An app without the command keeps nothing awake.
            bridge.invoke('core_playing', { playing }).catch(() => undefined);
        };
        tell(useCoreLive.getState().audio);
        const off = useCoreLive.subscribe((state) => tell(state.audio));
        const listening = bridge.listen('close-held', () => {
            toast.warning('Still playing', { id: 'close-held', description: 'Close again to quit.', duration: 5000 });
        });
        return () => {
            off();
            void listening.then((stop) => stop()).catch(() => undefined);
        };
        // The bridge is the app's own and does not change while the page lives.
        // eslint-disable-next-line react-hooks/exhaustive-deps -- a fresh wrapper each render
    }, []);
}
