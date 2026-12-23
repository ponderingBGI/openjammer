import { useEffect, useMemo, useRef, useState } from 'react';
import { HINTS } from '../../hints';
import { Chip, Modal, PanelHeader, Swatch, Tabs } from '@openjammer/oj-ui';
import type { HintEntry } from '@openjammer/oj-ui';
import { themes, applyTheme, getThemeById, getSavedThemeId, saveThemeId } from '@openjammer/oj-tokens';
import { KeybindingsPanelSafe } from './KeybindingsPanel';
import { CoreAudioSettings } from './CoreAudioSettings';
import { UpdatesPanel } from './UpdatesPanel';
import { AboutPanel } from './AboutPanel';
import './SettingsPanel.css';
import { useModalKeymap } from '../../keymap/useKeymap';

export type TabId = 'appearance' | 'audio' | 'keybindings' | 'updates' | 'about';

/**
 * The tab name is the only visible word; what the tab holds is its hint (and
 * its explain-mode text), not a sentence under the dialog title.
 */
const TABS: { value: TabId; label: string; hint: HintEntry }[] = [
    { value: 'appearance', label: 'Appearance', hint: HINTS.tabAppearance },
    { value: 'audio', label: 'Audio', hint: HINTS.tabAudio },
    { value: 'keybindings', label: 'Keybindings', hint: HINTS.tabKeybindings },
    { value: 'updates', label: 'Updates', hint: HINTS.tabUpdates },
    { value: 'about', label: 'About', hint: HINTS.tabAbout },
];

/**
 * Settings — one overlay dialog, a vertical tab sidebar, and five calm forms
 * built from the shared `.oj-set-*` row vocabulary (see SettingsPanel.css).
 *
 * The overlay chrome is the oj-ui Modal: it owns the scrim, Escape, the Tab
 * focus trap, initial focus and focus restoration, so this component never
 * hand-rolls any of it. `useModalKeymap` still parks the app keymap while the
 * dialog is up, so a shortcut typed in here never reaches the canvas.
 */
export function SettingsPanel({ onClose, tab = 'appearance' }: { onClose: () => void; tab?: TabId }) {
    const [activeTab, setActiveTab] = useState<TabId>(tab);
    const [selectedTheme, setSelectedTheme] = useState(getSavedThemeId());
    const themeGroupRef = useRef<HTMLDivElement>(null);
    useModalKeymap('settings', true);

    useEffect(() => {
        const syncTheme = () => setSelectedTheme(getSavedThemeId());
        window.addEventListener('openjammer:theme-change', syncTheme);
        window.addEventListener('storage', syncTheme);
        syncTheme();
        return () => {
            window.removeEventListener('openjammer:theme-change', syncTheme);
            window.removeEventListener('storage', syncTheme);
        };
    }, []);

    const handleThemeChange = (themeId: string) => {
        setSelectedTheme(themeId);
        const theme = getThemeById(themeId);
        if (theme) {
            applyTheme(theme);
            saveThemeId(themeId);
        }
    };

    const version = useMemo(
        () => (typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.0.0-dev'),
        [],
    );

    return (
        <Modal open onClose={onClose} ariaLabel="Settings" align="center" size="auto">
            <div className="oj-settings">
                <PanelHeader
                    title="Settings"
                    badge={<Chip title="Application version">v{version}</Chip>}
                    onClose={onClose}
                />

                <div className="oj-settings__body">
                    <div className="oj-settings__sidebar oj-scroll">
                        <Tabs
                            aria-label="Settings sections"
                            value={activeTab}
                            onChange={setActiveTab}
                            options={TABS}
                        />
                    </div>

                    <div className="oj-settings__pane oj-scroll">
                        {activeTab === 'appearance' && (
                            <div className="oj-set">
                                <section className="oj-set-section">
                                    <h3 className="oj-set-section__title">Theme</h3>
                                    <div
                                        className="oj-set-themes"
                                        role="radiogroup"
                                        aria-label="Interface theme"
                                        ref={themeGroupRef}
                                    >
                                        {themes.map((theme, index) => (
                                            <Swatch
                                                key={theme.id}
                                                role="radio"
                                                aria-checked={selectedTheme === theme.id}
                                                aria-pressed={undefined}
                                                tabIndex={selectedTheme === theme.id ? 0 : -1}
                                                bg={theme.colors.bgPrimary}
                                                node={theme.colors.bgNode}
                                                name={theme.name}
                                                selected={selectedTheme === theme.id}
                                                onSelect={() => handleThemeChange(theme.id)}
                                                onKeyDown={(event) => {
                                                    if (event.key === ' ') {
                                                        event.preventDefault();
                                                        handleThemeChange(theme.id);
                                                        return;
                                                    }
                                                    const delta = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
                                                    if (!delta) return;
                                                    event.preventDefault();
                                                    const next = themes[(index + delta + themes.length) % themes.length]!;
                                                    handleThemeChange(next.id);
                                                    requestAnimationFrame(() => themeGroupRef.current?.querySelector<HTMLButtonElement>(`[role="radio"][aria-checked="true"]`)?.focus());
                                                }}
                                            />
                                        ))}
                                    </div>
                                </section>
                            </div>
                        )}
                        {activeTab === 'audio' && <CoreAudioSettings />}
                        {activeTab === 'keybindings' && <KeybindingsPanelSafe />}
                        {activeTab === 'updates' && <UpdatesPanel />}
                        {activeTab === 'about' && <AboutPanel />}
                    </div>
                </div>
            </div>
        </Modal>
    );
}
