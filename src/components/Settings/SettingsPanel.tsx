/**
 * Settings: one column beside the canvas, not a window over it. What is changed
 * here is seen and heard at once, since everything behind it goes on.
 *
 * Its first page is a search and the categories, each saying what it is on now.
 * A category holds the rows of its settings (`settings.ts`), and what has more
 * to show than a row: the latency, the two lit rooms, a keyboard, the version.
 * What is searched for is changed right in the row it is found in.
 */

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { IconChevronRight, Input, PanelHeader, Swatch } from '@openjammer/oj-ui';
import { getSavedThemeId, themes } from '@openjammer/oj-tokens';
import { modelName, SERVICE_NAMES, useAccount } from '../../ai/ask/account';
import { useCoreLive } from '../../core/coreLiveStore';
import { useCoreRuntime } from '../../core/coreRuntime';
import { CATEGORIES, type Category } from '../../store/setting';
import { Who } from '../Ask/Who';
import { Beside } from '../Beside/Beside';
import { AboutPanel } from './AboutPanel';
import { NULL } from './audioChoices';
import { changeTheme } from './changeTheme';
import { CoreAudioSettings } from './CoreAudioSettings';
import { KeybindingsPanelSafe } from './KeybindingsPanel';
import { SettingRow } from './SettingRow';
import { allSettings, findSettings, followSettings } from './settings';
import { useSettingsPanel } from './settingsOpen';
import { UpdatesPanel } from './UpdatesPanel';
import './SettingsPanel.css';

/** Dark or light: two small rooms, and the one that is lit. */
function ThemePicker() {
    const selected = getSavedThemeId();
    const group = useRef<HTMLDivElement>(null);

    const pick = (id: string) => {
        if (id === selected) return;
        const at = themes.findIndex((theme) => theme.id === id);
        void changeTheme(id, group.current?.children[at]);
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

/** What a category shows besides rows, and the settings that are in that already. */
const PAGES: Readonly<Partial<Record<Category, { own?: readonly string[]; Page: (props: { children: ReactNode }) => ReactNode }>>> = {
    sound: { Page: CoreAudioSettings },
    assistant: { own: ['assistant', 'model', 'reasoning', 'reach', 'unasked'], Page: ({ children }) => <><Who inside onDone={() => {}} />{children}</> },
    keys: { own: allSettings().filter(({ category }) => category === 'keys').map(({ id }) => id), Page: KeybindingsPanelSafe },
    look: { own: ['theme'], Page: ({ children }) => <><ThemePicker />{children}</> },
    app: { own: ['auto-update', 'channel'], Page: ({ children }) => <><UpdatesPanel />{children}<AboutPanel /></> },
};

/** What it is on now, in a few words, or else what is in it. */
function standing(category: Category, about: string): { words: string; wrong?: boolean } {
    if (category === 'sound') {
        if (useCoreRuntime.getState().status !== 'live') return { words: 'Not connected to the engine', wrong: true };
        const { audio } = useCoreLive.getState();
        if (!audio || audio.device === NULL) return { words: 'No sound card', wrong: true };
        return { words: `${audio.device}, ${Math.round(audio.latencyMs)} ms` };
    }
    if (category === 'assistant') {
        const { account } = useAccount.getState();
        return { words: account ? [SERVICE_NAMES[account.service], modelName(account)].filter(Boolean).join(', ') : 'Nobody yet' };
    }
    if (category === 'look') return { words: themes.find(({ id }) => id === getSavedThemeId())?.name ?? about };
    return { words: about };
}

export function SettingsPanel() {
    const asked = useSettingsPanel((state) => state.asked);
    const close = useSettingsPanel((state) => state.close);
    const [at, setAt] = useState(asked);
    const [was, setWas] = useState(asked);
    const [query, setQuery] = useState('');
    // Asked for by name while they are open: they go there.
    if (asked !== was) {
        setWas(asked);
        setAt(asked);
        setQuery('');
    }
    const [, setTurned] = useState(0);
    useEffect(() => followSettings(() => setTurned((n) => n + 1)), []);
    const field = useRef<HTMLInputElement>(null);
    const list = useRef<HTMLDivElement>(null);
    const category = CATEGORIES.find(({ id }) => id === at?.category);

    const looking = query.trim() !== '';
    // What is looked for anew, like the outputs: once when it can be seen.
    const seen = category?.id ?? (looking ? 'all' : '');
    useEffect(() => {
        if (!seen) return;
        const those = allSettings().filter((setting) => seen === 'all' || setting.category === seen);
        for (const freshen of new Set(those.map((setting) => setting.freshen))) freshen?.();
    }, [seen]);

    const back = () => {
        const from = category?.id;
        setAt(null);
        requestAnimationFrame(() => (list.current?.querySelector<HTMLElement>(`[data-category="${from}"]`) ?? field.current)?.focus({ preventScroll: true }));
    };
    /** The arrows go from the search down the categories, and back up into it. */
    const walk = (event: KeyboardEvent) => {
        if (event.key === 'Escape' && query) {
            event.stopPropagation();
            setQuery('');
            return field.current?.focus();
        }
        const by = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
        const stops = [field.current, ...(list.current?.querySelectorAll<HTMLElement>('[data-category]') ?? [])];
        const now = stops.indexOf(event.target as HTMLInputElement);
        if (now < 0) return;
        if (by) {
            event.preventDefault();
            stops[Math.min(stops.length - 1, Math.max(0, now + by))]?.focus();
        } else if (event.key === 'Enter' && now === 0) stops[1]?.click();
    };

    return (
        <Beside label="Settings" size="form" onClose={close} className="oj-settings">
            <PanelHeader title={category?.name ?? 'Settings'} onBack={category && back} backLabel="All settings" onClose={close} />
            {category
                ? <CategoryPage key={category.id} category={category.id} landed={at?.setting} />
                : (
                    <div className="oj-settings__home" onKeyDown={walk}>
                        <div className="oj-settings__search">
                            <Input ref={field} type="search" data-autofocus aria-label="Search the settings" placeholder="Search" autoComplete="off" spellCheck={false} value={query} onChange={(event) => setQuery(event.target.value)} />
                        </div>
                        <div ref={list} className="oj-settings__parts oj-scroll">
                            {looking ? <Found query={query} onGo={(category, setting) => { setAt({ category, setting }); }} /> : <Categories onGo={(category) => setAt({ category })} />}
                        </div>
                    </div>
                )}
        </Beside>
    );
}

function Categories({ onGo }: { onGo: (category: Category) => void }) {
    return (
        <nav className="oj-settings__categories" aria-label="Categories">
            {CATEGORIES.map(({ id, name, about }) => {
                const { words, wrong } = standing(id, about);
                return (
                    <button key={id} type="button" className="oj-settings__category" data-category={id} onClick={() => onGo(id)}>
                        <span className="oj-settings__name">{name}</span>
                        <span className="oj-settings__now" data-wrong={wrong}>{words}</span>
                        <IconChevronRight size={14} aria-hidden="true" />
                    </button>
                );
            })}
        </nav>
    );
}

function Found({ query, onGo }: { query: string; onGo: (category: Category, setting: string) => void }) {
    const groups = findSettings(query);
    if (!groups.length) return <p className="oj-set-note">No setting is called that.</p>;
    return groups.map(({ category, name, found }) => (
        <section key={category} className="oj-set-section" aria-label={name}>
            <button type="button" className="oj-settings__where" data-category={category} onClick={() => onGo(category, found[0]!.id)}>
                {name}
                <IconChevronRight size={12} aria-hidden="true" />
            </button>
            {found.map((setting) => <SettingRow key={setting.id} setting={setting} />)}
        </section>
    ));
}

function CategoryPage({ category, landed }: { category: Category; landed?: string }) {
    const { own = [], Page } = PAGES[category] ?? {};
    const rest = useMemo(() => allSettings().filter((setting) => setting.category === category && !own.includes(setting.id)), [category, own]);
    const rows = rest.length > 0 && (
        <section className="oj-set-section">
            {rest.map((setting) => <SettingRow key={setting.id} setting={setting} landed={landed === setting.id} />)}
        </section>
    );
    return (
        <div className="oj-settings__parts oj-scroll" data-settings-category={category}>
            {Page ? <Page>{rows}</Page> : rows}
        </div>
    );
}
