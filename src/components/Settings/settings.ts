/**
 * Every setting that can be changed where it is found. The search window shows
 * each in a row with its control (`Ask/SettingControl.tsx`); what is changed
 * there is what the panel shows, for both go by the same stores.
 */

import { getSavedThemeId, themes } from '@openjammer/oj-tokens';
import { toast } from 'sonner';
import { askProgram, modelName, levelOf, levelsOf, modelsOf, thinkAt, useAccount, type OwnProgram } from '../../ai/ask/account';
import { lookForModels, useModels } from '../../ai/assistant/models';
import { NAMES, programOf, serviceOf } from '../../ai/assistant/programs';
import { actUnasked, lookForAssistants, openjammerAlone, pickFolder, useReach } from '../../ai/assistant/shell';
import { getInvoke, isTauri } from '../../ai/tauri';
import { changeAudio, listDevices, loadRemembered, useCoreAudioSettings } from '../../core/coreAudioSettings';
import { formatRate } from '../../core/coreLive';
import { setCoreLevel, useCoreLive } from '../../core/coreLiveStore';
import { useCoreRuntime } from '../../core/coreRuntime';
import { inWebCore } from '../../core/coreSwitch';
import type { UpdateStatus } from '../../hooks/useNativeUpdater';
import { useAskStore } from '../../store/askStore';
import { useAudioStore } from '../../store/audioStore';
import type { Action } from '../../store/commandRegistry';
import { keybindingActions, keyComboToString, useKeybindingsStore } from '../../store/keybindingsStore';
import { CATEGORIES, type Category, type Setting } from '../../store/setting';
import { setInTime, useInTime } from '../../song/inTime';
import { setTempoFollows, useTempoFollows } from '../../song/tempoFollow';
import { useUpdatePreferences, type UpdateChannel } from '../../store/updatePreferencesStore';
import { inputsToChoose, NULL, outputsToChoose, ratesToChoose } from './audioChoices';
import { changeTheme } from './changeTheme';
import { useSettingsPanel } from './settingsOpen';

const said = (error: unknown) => (error instanceof Error ? error.message : String(error));

// ---- the sound ----

const session = () => useCoreRuntime.getState().binding?.session ?? null;
/** The card that plays, where there is one to set: a page plays as the browser does. */
const card = () => (inWebCore() || useCoreRuntime.getState().status !== 'live' ? null : useCoreLive.getState().audio);
const busy = () => useCoreAudioSettings.getState().changing !== null;

/** The engine keeps what it had where it cannot, and says why. */
async function sound(what: 'device' | 'input' | 'rate', value: string | number): Promise<string | void> {
    if (await changeAudio(session(), what, value)) return;
    const { refused } = useCoreAudioSettings.getState();
    if (refused) toast.error('The engine kept what it had', { description: refused });
    return refused ?? 'the engine kept what it had';
}

const devices = () => {
    void loadRemembered();
    if (!inWebCore()) void listDevices(session());
};
const asOptions = (items: readonly { id: string; label: string; lowLatency?: boolean }[]) => items.map(({ id, label, lowLatency }) => ({ value: id, label, fast: lowLatency }));

// ---- the assistant ----

/** The program of theirs that does the asking. */
const program = () => {
    const { account } = useAccount.getState();
    return account && programOf(account.service) ? account : null;
};
/** The one that waits was started with what it could do before. */
const reaches = (what: Promise<unknown>): Promise<string | void> => what.then(() => useAskStore.getState().ready()).catch((error: unknown) => {
    toast.error('That did not work', { description: said(error) });
    return said(error);
});

// ---- updates ----

let updates: UpdateStatus | null = null;
const heard = new Set<() => void>();
const lookAtUpdates = () => void getInvoke()?.('update_status').then((status) => {
    updates = status as UpdateStatus;
    heard.forEach((tell) => tell());
}, () => {});

interface Listed extends Setting {
    keywords: string[];
    aka?: string[];
}

const SETTINGS: readonly Listed[] = [
    {
        id: 'theme', title: 'Theme', category: 'look', about: 'Light or dark.', keywords: ['appearance', 'colours', 'colors', 'look', 'night', 'day'], aka: themes.flatMap(({ name }) => [`${name} mode`, `${name} theme`]),
        read: () => ({ is: 'choice', value: getSavedThemeId(), options: themes.map(({ id, name }) => ({ value: id, label: name, aka: [`${name} mode`, `${name} theme`] })), pick: (to, from) => void changeTheme(to, from) }),
    },
    {
        id: 'output', title: 'Output', category: 'sound', about: 'Where the engine sends the sound. Changing it pauses the sound for a moment.', keywords: ['output device', 'sound card', 'speaker', 'headphones', 'audio interface', 'audio device', 'sound output'], freshen: devices,
        read: () => {
            const audio = card();
            if (!audio) return null;
            const { outputs, remembered } = useCoreAudioSettings.getState();
            const { value, items } = outputsToChoose(audio, outputs, remembered);
            return { is: 'choice', value, options: asOptions(items), busy: busy(), careful: true, pick: (to) => sound('device', to) };
        },
    },
    {
        id: 'volume', title: 'Volume', category: 'sound', about: 'How loud the output plays. The volume of the computer may not reach it.', keywords: ['output volume', 'master volume', 'loudness', 'louder', 'quieter'],
        read: () => {
            const audio = card();
            const engine = session();
            if (!engine || audio?.level === undefined || audio.device === NULL) return null;
            return { is: 'level', value: audio.level, min: 0, max: 1, step: 0.01, put: (level) => setCoreLevel(engine, level).then((answer) => (answer && !answer.ok ? answer.reasons.join(' ') : undefined)) };
        },
    },
    {
        id: 'input', title: 'Input', category: 'sound', about: 'What microphone cards hear. Use headphones to avoid feedback.', yours: { why: 'opening a sound input is the person\'s own choice', but: 'off' }, keywords: ['input device', 'microphone', 'mic', 'line in', 'audio interface', 'audio device', 'sound input'], freshen: devices,
        read: () => {
            if (inWebCore() || useCoreRuntime.getState().status !== 'live') return null;
            const { inputs, remembered } = useCoreAudioSettings.getState();
            const { value, items } = inputsToChoose(useCoreLive.getState().input, inputs, remembered);
            return { is: 'choice', value, options: asOptions(items), busy: busy(), careful: true, pick: (to) => sound('input', to) };
        },
    },
    {
        id: 'rate', title: 'Sample rate', category: 'sound', about: 'The rate the card runs at. It waits while a take records or the song plays.', keywords: ['khz', 'hz', 'audio quality'], freshen: devices,
        read: () => {
            const audio = card();
            if (!audio) return null;
            const options = ratesToChoose(audio, useCoreAudioSettings.getState().outputs).map((rate) => ({ value: String(rate), label: formatRate(rate) }));
            return { is: 'choice', value: String(audio.rate), options, busy: busy(), careful: true, pick: (to) => sound('rate', Number(to)) };
        },
    },
    {
        id: 'velocity', title: 'Key velocity', category: 'playing', about: 'How hard the keys of the computer play.', keywords: ['velocity', 'how hard the keys play', 'computer keyboard'],
        read: () => {
            const { defaultVelocity, setDefaultVelocity } = useAudioStore.getState();
            return { is: 'level', value: defaultVelocity, min: 0.05, max: 1, step: 0.05, put: setDefaultVelocity };
        },
    },
    {
        id: 'assistant', title: 'Assistant runs on', category: 'assistant', about: 'Which of your own programs does the asking.', yours: { why: 'whom they ask and what that costs is theirs to choose' }, keywords: ['ai', 'claude', 'claude code', 'codex', 'chatgpt', 'gpt', 'pi', 'antigravity', 'gemini', 'provider', 'assistant'],
        freshen: () => void lookForAssistants().catch(() => {}),
        read: () => {
            const account = program();
            const { here } = useReach.getState();
            if (!account) return null;
            const all = [...new Set([programOf(account.service)!, ...here])];
            return { is: 'choice', value: account.service, options: all.map((one) => ({ value: serviceOf(one), label: NAMES[one] })), pick: (to) => { if (to !== account.service) askProgram(to as OwnProgram); } };
        },
    },
    {
        id: 'model', title: 'Assistant model', category: 'assistant', about: 'The model it thinks with.', yours: { why: 'whom they ask and what that costs is theirs to choose' }, keywords: ['ai', 'model', 'opus', 'sonnet', 'haiku', 'fable', 'gpt', 'astra', 'sol', 'gemini', 'neon'],
        freshen: () => {
            const account = program();
            if (account) void lookForModels(programOf(account.service)!);
        },
        read: () => {
            const account = program();
            if (!account) return null;
            const models = modelsOf(account.service);
            if (!models.length) return null;
            return { is: 'choice', value: account.model, says: modelName(account), options: models.map(({ id, name }) => ({ value: id, label: name, aka: [id] })), pick: (to) => askProgram(account.service as OwnProgram, to) };
        },
    },
    {
        id: 'reasoning', title: 'Assistant reasoning', category: 'assistant', about: 'How long it thinks before it acts. Longer is better at hard things, and slower.', keywords: ['ai', 'reasoning', 'effort', 'thinking', 'level'],
        aka: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'].flatMap((level) => [`${level} reasoning`, `reasoning ${level}`, `${level} effort`]),
        freshen: () => {
            const account = program();
            if (account) void lookForModels(programOf(account.service)!);
        },
        read: () => {
            const account = program();
            const levels = account ? levelsOf(account) : [];
            if (!account || levels.length < 2) return null;
            return { is: 'choice', value: levelOf(account), options: levels.map(({ id, name }) => ({ value: id, label: name, aka: [`${name} reasoning`, `reasoning ${name}`, `${name} effort`] })), pick: (to) => thinkAt(account, to) };
        },
    },
    {
        id: 'reach', title: 'Assistant reach', category: 'assistant', about: 'Openjammer only, or a folder of this computer too.', yours: { why: 'how far an assistant may reach is theirs to decide' }, keywords: ['ai', 'permission', 'folder', 'root folder', 'sandbox', 'my computer', 'openjammer only', 'access'],
        freshen: () => void lookForAssistants().catch(() => {}),
        read: () => {
            if (!program()) return null;
            const { folder } = useReach.getState();
            const options = [{ value: 'alone', label: 'Openjammer only' }, ...(folder ? [{ value: 'folder', label: folder }] : []), { value: 'pick', label: folder ? 'Another folder…' : 'My computer…' }];
            return { is: 'choice', value: folder ? 'folder' : 'alone', says: folder ? 'My computer' : undefined, options, careful: true, pick: (to) => (to === 'folder' ? undefined : reaches(to === 'pick' ? pickFolder() : openjammerAlone())) };
        },
    },
    {
        id: 'unasked', title: 'Act without asking', category: 'assistant', about: 'It does what it wants to on this computer without asking you first.', yours: { why: 'how far an assistant may reach is theirs to decide' }, keywords: ['ai', 'permission', 'bypass', 'bypass permissions', 'assistant'],
        read: () => {
            const { folder, unasked } = useReach.getState();
            return program() && folder ? { is: 'switch', on: unasked, turn: (on) => reaches(actUnasked(on)) } : null;
        },
    },
    {
        id: 'in-time', title: 'Snap to the beat', category: 'playing', about: 'A note you play a little off lands on the beat. Rolls and slides stay as you played them.', keywords: ['quantize', 'in time', 'timing', 'grid', 'tighten', 'record', 'magnet'],
        read: () => ({ is: 'switch', on: useInTime.getState().on, turn: setInTime }),
    },
    {
        id: 'tempo-follows', title: 'Tempo follows your playing', category: 'playing', about: 'Slow down or speed up, and the beat of the song goes with you.', keywords: ['dynamic', 'bpm', 'beats per minute', 'rubato', 'slower', 'faster', 'free', 'tempo'],
        read: () => ({ is: 'switch', on: useTempoFollows.getState().on, turn: setTempoFollows }),
    },
    {
        id: 'auto-update', title: 'Automatic updates', category: 'app', about: 'New versions are put in by themselves.', yours: { why: 'what is installed on their computer is theirs to decide' }, keywords: ['update', 'updates', 'version'], freshen: lookAtUpdates,
        read: () => {
            const { autoUpdateEnabled, pinnedVersion, setAutoUpdateEnabled } = useUpdatePreferences.getState();
            // Known not to be able to: a package of the system's, or a build of one's own.
            if (!isTauri() || pinnedVersion || updates?.can_auto_update === false) return null;
            return { is: 'switch', on: autoUpdateEnabled, turn: setAutoUpdateEnabled };
        },
    },
    {
        id: 'channel', title: 'Release channel', category: 'app', about: 'Stable is tried the most. Canari has everything new first.', yours: { why: 'what is installed on their computer is theirs to decide' }, keywords: ['update', 'updates', 'stable', 'canari', 'canary', 'beta', 'version'],
        read: () => {
            const { updateChannel, pinnedVersion, setUpdateChannel } = useUpdatePreferences.getState();
            if (pinnedVersion) return null;
            return { is: 'choice', value: updateChannel, options: [{ value: 'stable', label: 'Stable' }, { value: 'canary', label: 'Canari' }], careful: true, pick: (to) => setUpdateChannel(to as UpdateChannel) };
        },
    },
];

const actionOf = ({ keywords, aka, ...setting }: Listed): Action => ({
    id: `app.setting.${setting.id}`,
    title: setting.title,
    group: 'Settings',
    keywords,
    aka,
    targets: ['global'],
    surfaces: ['palette'],
    enabled: () => setting.read() !== null,
    setting,
    run: () => useSettingsPanel.getState().show(setting.category, setting.id),
});

/** Opens the settings at it. */
export const showSetting = ({ category, id }: Setting): void => useSettingsPanel.getState().show(category, id);

export const settingActions = (): Action[] => SETTINGS.map(actionOf);

/** "undo shortcut", "shortcut for undo": the keys of what the app does, asked for by that word, since there are many. */
const KEYS = /\b(?:shortcuts?|hotkeys?|keybindings?|keys)\b/i;
const BESIDES = /\b(?:the|for|of|to|change|set|remap|keyboard|my)\b/gi;

export function shortcutActions(query: string, most: number): Action[] {
    if (!KEYS.test(query)) return [];
    const words = query.replace(KEYS, ' ').replace(BESIDES, ' ').toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    return keybindingActions
        .filter(({ label }) => words.every((word) => label.toLowerCase().split(/[\s/-]+/).some((own) => own.startsWith(word))))
        .sort((a, b) => a.label.length - b.label.length)
        .slice(0, most)
        .map((action) => actionOf(keysOf(action)));
}

const keysOf = ({ id, label }: (typeof keybindingActions)[number]): Listed => ({
    id: `keys.${id}`, title: label, category: 'keys', about: `The keys for: ${label}.`, keywords: [],
    read: () => {
        const { getBinding, setBinding } = useKeybindingsStore.getState();
        return { is: 'keys', combo: getBinding(id), put: (combo) => setBinding(id, combo) };
    },
});

/** The keys that do what an action does, where there are any: it is called the same in both. */
export function keysFor(title: string): string | undefined {
    const name = title.toLowerCase();
    const same = keybindingActions.find(({ label }) => label.toLowerCase() === name);
    const combo = same && useKeybindingsStore.getState().getBinding(same.id);
    return combo ? keyComboToString(combo) : undefined;
}

/** The keys of all the app does, as actions. */
export const allShortcuts = (): Action[] => keybindingActions.map((action) => actionOf(keysOf(action)));

/** All of them, those there is nothing to set of now too. */
export const allSettings = (): readonly Listed[] => [...SETTINGS, ...keybindingActions.map(keysOf)];

/** Those that fit all the words, by category; what is called so comes first. */
export function findSettings(query: string): { category: Category; name: string; found: Listed[] }[] {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    const starts = (text: string, word: string) => text.toLowerCase().split(/[\s/().,-]+/).some((own) => own.startsWith(word));
    const names = new Map(CATEGORIES.map(({ id, name }) => [id, name] as const));
    const score = ({ title, keywords, aka = [], about, category }: Listed): number => {
        const own = [title, ...keywords, ...aka].join(' ');
        if (words.every((word) => starts(title, word))) return 3;
        if (words.every((word) => starts(own, word))) return 2;
        return words.every((word) => starts(`${own} ${about} ${names.get(category)}`, word)) ? 1 : 0;
    };
    const fits = allSettings().map((setting) => ({ setting, score: score(setting) })).filter(({ setting, score }) => score && setting.read() !== null).sort((a, b) => b.score - a.score);
    const groups = new Map<Category, Listed[]>();
    for (const { setting } of fits) groups.set(setting.category, [...(groups.get(setting.category) ?? []), setting]);
    return [...groups].map(([category, found]) => ({ category, name: names.get(category)!, found }));
}

/** Be told whenever one of them may read differently. */
export function followSettings(tell: () => void): () => void {
    const live = () => {
        const { audio, input } = useCoreLive.getState();
        return [audio, input] as const;
    };
    let was = live();
    const offs = [
        // The notes others play go by in the same store, and are nothing to a setting.
        useCoreLive.subscribe(() => {
            const now = live();
            if (now[0] === was[0] && now[1] === was[1]) return;
            was = now;
            tell();
        }),
        ...[useCoreAudioSettings, useAudioStore, useAccount, useReach, useModels, useUpdatePreferences, useKeybindingsStore, useInTime, useTempoFollows, useCoreRuntime].map((store) => (store.subscribe as (listener: () => void) => () => void)(tell)),
    ];
    window.addEventListener('openjammer:theme-change', tell);
    heard.add(tell);
    return () => {
        offs.forEach((off) => off());
        window.removeEventListener('openjammer:theme-change', tell);
        heard.delete(tell);
    };
}
