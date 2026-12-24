/**
 * Settings: one column beside the canvas, not a window over it. What is changed
 * here is seen and heard at once, since everything behind it goes on.
 *
 * There are no tabs. The parts follow one another, each saying what it is by
 * what it shows: two lit rooms, the latency, a keyboard, the version. Asked for
 * by name ("audio settings"), it opens at that part.
 */

import { useEffect, useRef, useState } from 'react';
import { PanelHeader, Swatch } from '@openjammer/oj-ui';
import { getSavedThemeId, themes } from '@openjammer/oj-tokens';
import { Beside } from '../Beside/Beside';
import { AboutPanel } from './AboutPanel';
import { changeTheme } from './changeTheme';
import { CoreAudioSettings } from './CoreAudioSettings';
import { KeybindingsPanelSafe } from './KeybindingsPanel';
import { useSettingsPanel, type SettingsPart } from './settingsOpen';
import { UpdatesPanel } from './UpdatesPanel';
import './SettingsPanel.css';

/** Dark or light: two small rooms, and the one that is lit. */
function ThemePicker() {
    const [selected, setSelected] = useState(getSavedThemeId);
    const group = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const sync = () => setSelected(getSavedThemeId());
        window.addEventListener('openjammer:theme-change', sync);
        window.addEventListener('storage', sync);
        return () => {
            window.removeEventListener('openjammer:theme-change', sync);
            window.removeEventListener('storage', sync);
        };
    }, []);

    const pick = (id: string) => {
        if (id === selected) return;
        const at = themes.findIndex((theme) => theme.id === id);
        setSelected(id);
        changeTheme(id, group.current?.children[at]);
    };

    return (
        <div className="oj-set-themes" role="radiogroup" aria-label="Theme" ref={group}>
            {themes.map((theme, index) => (
                <Swatch
                    key={theme.id}
                    role="radio"
                    aria-checked={selected === theme.id}
                    aria-pressed={undefined}
                    tabIndex={selected === theme.id ? 0 : -1}
                    bg={theme.colors.bgPrimary}
                    node={theme.colors.bgNode}
                    name={theme.name}
                    selected={selected === theme.id}
                    onSelect={() => pick(theme.id)}
                    onKeyDown={(event) => {
                        const delta = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
                        if (!delta) return;
                        event.preventDefault();
                        const next = (index + delta + themes.length) % themes.length;
                        pick(themes[next]!.id);
                        (group.current?.children[next] as HTMLElement | undefined)?.focus();
                    }}
                />
            ))}
        </div>
    );
}

const PARTS: readonly { part: SettingsPart; label: string; Panel: () => React.ReactNode }[] = [
    { part: 'appearance', label: 'Appearance', Panel: ThemePicker },
    { part: 'audio', label: 'Audio', Panel: CoreAudioSettings },
    { part: 'keybindings', label: 'Shortcuts', Panel: KeybindingsPanelSafe },
    { part: 'updates', label: 'Updates', Panel: UpdatesPanel },
    { part: 'about', label: 'About', Panel: AboutPanel },
];

export function SettingsPanel() {
    const asked = useSettingsPanel((state) => state.asked);
    const close = useSettingsPanel((state) => state.close);
    const root = useRef<HTMLDivElement>(null);

    // Opened by a key or by its name, the keys go with it; closed, they go back to where they were.
    useEffect(() => {
        const before = document.activeElement;
        root.current?.focus({ preventScroll: true });
        return () => {
            if (before instanceof HTMLElement && before.isConnected && document.activeElement === document.body) before.focus({ preventScroll: true });
        };
    }, []);
    useEffect(() => {
        if (!asked) return;
        root.current?.querySelector(`[data-settings-part="${asked.part}"]`)?.scrollIntoView?.({ block: 'start' });
    }, [asked]);

    return (
        <Beside ref={root} label="Settings" onClose={close} className="oj-settings">
            <PanelHeader title="Settings" onClose={close} />
            <div className="oj-settings__parts oj-scroll">
                {PARTS.map(({ part, label, Panel }) => (
                    <section key={part} className="oj-settings__part" data-settings-part={part} aria-label={label}>
                        <Panel />
                    </section>
                ))}
            </div>
        </Beside>
    );
}
