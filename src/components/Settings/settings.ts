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
import { keybindingActions, useKeybindingsStore } from '../../store/keybindingsStore';
import type { Setting } from '../../store/setting';
import { setInTime, useInTime } from '../../song/inTime';
import { setTempoFollows, useTempoFollows } from '../../song/tempoFollow';
import { useUpdatePreferences, type UpdateChannel } from '../../store/updatePreferencesStore';
import { inputsToChoose, NULL, outputsToChoose, ratesToChoose } from './audioChoices';
import { changeTheme } from './changeTheme';
import { useSettingsPanel, type SettingsPart } from './settingsOpen';

const said = (error: unknown) => (error instanceof Error ? error.message : String(error));

// ---- the sound ----

const session = () => useCoreRuntime.getState().binding?.session ?? null;
/** The card that plays, where there is one to set: a page plays as the browser does. */
const card = () => (inWebCore() || useCoreRuntime.getState().status !== 'live' ? null : useCoreLive.getState().audio);
const busy = () => useCoreAudioSettings.getState().changing !== null;

/** The engine keeps what it had where it cannot, and says why. */
async function sound(what: 'device' | 'input' | 'rate', value: string | number): Promise<void> {
    if (await changeAudio(session(), what, value)) return;
    const { refused } = useCoreAudioSettings.getState();
    if (refused) toast.error('The engine kept what it had', { description: refused });
}

const devices = () => {
    void loadRemembered();
    if (!inWebCore()) void listDevices(session());
};
const asOptions = (items: readonly { id: string; label: string }[]) => items.map(({ id, label }) => ({ value: id, label }));

// ---- the assistant ----

/** The program of theirs that does the asking. */
const program = () => {
    const { account } = useAccount.getState();
    return account && programOf(account.service) ? account : null;
};
/** The one that waits was started with what it could do before. */
const reaches = (what: Promise<unknown>) => void what.then(() => useAskStore.getState().ready()).catch((error: unknown) => toast.error('That did not work', { description: said(error) }));

// ---- updates ----

let updates: UpdateStatus | null = null;
const heard = new Set<() => void>();
const lookAtUpdates = () => void getInvoke()?.('update_status').then((status) => {
    updates = status as UpdateStatus;
    heard.forEach((tell) => tell());
}, () => {});

interface Listed extends Setting {
    part: SettingsPart;
    keywords: string[];
    aka?: string[];
}

const SETTINGS: readonly Listed[] = [
    {
        id: 'theme', title: 'Theme', part: 'appearance', keywords: ['appearance', 'colours', 'colors', 'look', 'night', 'day'], aka: themes.flatMap(({ name }) => [`${name} mode`, `${name} theme`]),
        read: () => ({ is: 'choice', value: getSavedThemeId(), options: themes.map(({ id, name }) => ({ value: id, label: name, aka: [`${name} mode`, `${name} theme`] })), pick: changeTheme }),
    },
    {
        id: 'output', title: 'Output', part: 'audio', keywords: ['output device', 'sound card', 'speaker', 'headphones', 'audio interface', 'audio device', 'sound output'], freshen: devices,
        read: () => {
            const audio = card();
            if (!audio) return null;
            const { outputs, remembered } = useCoreAudioSettings.getState();
            const { value, items } = outputsToChoose(audio, outputs, remembered);
            return { is: 'choice', value, options: asOptions(items), busy: busy(), careful: true, pick: (to) => void sound('device', to) };
        },
    },
    {
        id: 'volume', title: 'Volume', part: 'audio', keywords: ['output volume', 'master volume', 'loudness', 'louder', 'quieter'],
        read: () => {
            const audio = card();
            const engine = session();
            if (!engine || audio?.level === undefined || audio.device === NULL) return null;
            return { is: 'level', value: audio.level, min: 0, max: 1, step: 0.01, put: (level) => void setCoreLevel(engine, level) };
        },
    },
    {
        id: 'input', title: 'Input', part: 'audio', keywords: ['input device', 'microphone', 'mic', 'line in', 'audio interface', 'audio device', 'sound input'], freshen: devices,
        read: () => {
            if (inWebCore() || useCoreRuntime.getState().status !== 'live') return null;
            const { inputs, remembered } = useCoreAudioSettings.getState();
            const { value, items } = inputsToChoose(useCoreLive.getState().input, inputs, remembered);
            return { is: 'choice', value, options: asOptions(items), busy: busy(), careful: true, pick: (to) => void sound('input', to) };
        },
    },
    {
        id: 'rate', title: 'Sample rate', part: 'audio', keywords: ['khz', 'hz', 'audio quality'], freshen: devices,
        read: () => {
            const audio = card();
            if (!audio) return null;
            const options = ratesToChoose(audio, useCoreAudioSettings.getState().outputs).map((rate) => ({ value: String(rate), label: formatRate(rate) }));
            return { is: 'choice', value: String(audio.rate), options, busy: busy(), careful: true, pick: (to) => void sound('rate', Number(to)) };
        },
    },
    {
        id: 'velocity', title: 'Key velocity', part: 'audio', keywords: ['velocity', 'how hard the keys play', 'computer keyboard'],
        read: () => {
            const { defaultVelocity, setDefaultVelocity } = useAudioStore.getState();
            return { is: 'level', value: defaultVelocity, min: 0.05, max: 1, step: 0.05, put: setDefaultVelocity };
        },
    },
    {
        id: 'assistant', title: 'Assistant runs on', part: 'assistant', keywords: ['ai', 'claude', 'claude code', 'codex', 'chatgpt', 'gpt', 'pi', 'antigravity', 'gemini', 'provider', 'assistant'],
        freshen: () => void lookForAssistants().catch(() => {}),
        read: () => {
            const account = program();
            const { here } = useReach.getState();
            if (!account) return null;
            const all = [...new Set([programOf(account.service)!, ...here])];
            return { is: 'choice', value: account.service, options: all.map((one) => ({ value: serviceOf(one), label: NAMES[one] })), pick: (to) => to !== account.service && askProgram(to as OwnProgram) };
        },
    },
    {
        id: 'model', title: 'Assistant model', part: 'assistant', keywords: ['ai', 'model', 'opus', 'sonnet', 'haiku', 'fable', 'gpt', 'astra', 'sol', 'gemini', 'neon'],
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
        id: 'reasoning', title: 'Assistant reasoning', part: 'assistant', keywords: ['ai', 'reasoning', 'effort', 'thinking', 'level'],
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
        id: 'reach', title: 'Assistant reach', part: 'assistant', keywords: ['ai', 'permission', 'folder', 'root folder', 'sandbox', 'my computer', 'openjammer only', 'access'],
        freshen: () => void lookForAssistants().catch(() => {}),
        read: () => {
            if (!program()) return null;
            const { folder } = useReach.getState();
            const options = [{ value: 'alone', label: 'Openjammer only' }, ...(folder ? [{ value: 'folder', label: folder }] : []), { value: 'pick', label: folder ? 'Another folder…' : 'My computer…' }];
            return { is: 'choice', value: folder ? 'folder' : 'alone', says: folder ? 'My computer' : undefined, options, careful: true, pick: (to) => to !== 'folder' && reaches(to === 'pick' ? pickFolder() : openjammerAlone()) };
        },
    },
    {
        id: 'unasked', title: 'Act without asking', part: 'assistant', keywords: ['ai', 'permission', 'bypass', 'bypass permissions', 'assistant'],
        read: () => {
            const { folder, unasked } = useReach.getState();
            return program() && folder ? { is: 'switch', on: unasked, turn: (on) => reaches(actUnasked(on)) } : null;
        },
    },
    {
        id: 'in-time', title: 'Snap to the beat', part: 'audio', keywords: ['quantize', 'in time', 'timing', 'grid', 'tighten', 'record', 'magnet'],
        read: () => ({ is: 'switch', on: useInTime.getState().on, turn: setInTime }),
    },
    {
        id: 'tempo-follows', title: 'Tempo follows your playing', part: 'audio', keywords: ['dynamic', 'bpm', 'beats per minute', 'rubato', 'slower', 'faster', 'free', 'tempo'],
        read: () => ({ is: 'switch', on: useTempoFollows.getState().on, turn: setTempoFollows }),
    },
    {
        id: 'auto-update', title: 'Automatic updates', part: 'updates', keywords: ['update', 'updates', 'version'], freshen: lookAtUpdates,
        read: () => {
            const { autoUpdateEnabled, pinnedVersion, setAutoUpdateEnabled } = useUpdatePreferences.getState();
            // Known not to be able to: a package of the system's, or a build of one's own.
            if (!isTauri() || pinnedVersion || updates?.can_auto_update === false) return null;
            return { is: 'switch', on: autoUpdateEnabled, turn: setAutoUpdateEnabled };
        },
    },
    {
        id: 'channel', title: 'Release channel', part: 'updates', keywords: ['update', 'updates', 'stable', 'canari', 'canary', 'beta', 'version'],
        read: () => {
            const { updateChannel, pinnedVersion, setUpdateChannel } = useUpdatePreferences.getState();
            if (pinnedVersion) return null;
            return { is: 'choice', value: updateChannel, options: [{ value: 'stable', label: 'Stable' }, { value: 'canary', label: 'Canari' }], pick: (to) => setUpdateChannel(to as UpdateChannel) };
        },
    },
];

const actionOf = ({ part, keywords, aka, ...setting }: Listed): Action => ({
    id: `app.setting.${setting.id}`,
    title: setting.title,
    group: 'Settings',
    keywords,
    aka,
    targets: ['global'],
    surfaces: ['palette'],
    enabled: () => setting.read() !== null,
    setting,
    run: () => useSettingsPanel.getState().show(part),
});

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
        .map(({ id, label }) => actionOf({
            id: `keys.${id}`, title: label, part: 'keybindings', keywords: [],
            read: () => {
                const { getBinding, setBinding } = useKeybindingsStore.getState();
                return { is: 'keys', combo: getBinding(id), put: (combo) => setBinding(id, combo) };
            },
        }));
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
        ...[useCoreAudioSettings, useAudioStore, useAccount, useReach, useModels, useUpdatePreferences, useKeybindingsStore, useInTime, useTempoFollows].map((store) => (store.subscribe as (listener: () => void) => () => void)(tell)),
    ];
    window.addEventListener('openjammer:theme-change', tell);
    heard.add(tell);
    return () => {
        offs.forEach((off) => off());
        window.removeEventListener('openjammer:theme-change', tell);
        heard.delete(tell);
    };
}
