/**
 * The pads and buttons of a device show what they do, in the colours of the
 * screen, so that a stage needs none: a pad that plays wears the colour of its
 * lane and flashes as it is heard, struck by a hand or by the song; one that
 * presses a button is lit while that is on. What does nothing is dark.
 *
 * Resting lights are low: they are for the dark, and what is on stands out.
 */

import { atWork, useAskStore } from '../store/askStore';
import { cardTint } from '../components/Arrangement/cardLanes';
import { tintHex } from '../components/Arrangement/trackTint';
import { at, between, lightsAt, lightsOf, rgbOf, vivid, type DeviceLights, type Rgb } from '../midi/lights';
import { partOf, readMap, type Entry } from '../midi/controls';
import { hearsPort, onHeard, useDevices } from '../midi/deviceStore';
import { deviceOf, portNamed, readSource } from '../midi/devices';
import { readDoes } from '../midi/does';
import { useArrangementStore } from '../store/arrangementStore';
import { followToday, graphToday } from '../steps/look';
import { playedFrom } from '../song/beginSong';
import { sectionOf, spanAt } from '../song/goTo';
import type { Arrangement } from '../song/types';
import { parseNote } from './coreLive';
import { idOfName } from './coreSongNotes';
import { micIsOn, talksAside, useTooLoud } from './microphones';
import { useCoreClock } from './coreClock';
import { CORE_KIND_KEY } from './nodeKeys';
import { quoteText } from './protocol';
import { isTriedOut } from './tryOut';
import type { CoreSession } from './CoreSession';
import type { CoreValueHub } from './coreValues';

const WHITE: Rgb = [1, 1, 1];
const OFF: Rgb = [0, 0, 0];
const GREEN: Rgb = [0, 1, 0.12];
const RED: Rgb = [1, 0, 0];
const AMBER: Rgb = [1, 0.42, 0];
/** What rests, and what is on. */
const REST = 0.42;
const ON = 1;
/** A pad that was struck goes back to its colour in so long, in milliseconds. */
const FLASH_MS = 160;
/** Between two looks while something moves, and while nothing does. */
const FRAME_MS = 33;
const CALM_MS = 250;
/** What a hand struck and what was played so soon after it are one, in milliseconds. */
const SAME_MS = 60;
/** The most messages said at once (`core/oj/src/pads.rs`). */
const MOST = 256;
/** After so long without a hand on it a knob shows what it is set to, in milliseconds. */
const LEFT_MS = 400;
/** How often a device that forgets is told all of it again, in milliseconds. */
const AGAIN_MS = 3_000;

/** Everything a light goes by, at one moment. */
export interface Now {
    /** By the clock of the page, in milliseconds. */
    t: number;
    rolls: boolean;
    records: boolean;
    loops: boolean;
    clicks: boolean;
    /** How far into its beat the song is, 0 to 1; null while it stands. */
    beat: number | null;
    /** The assistant: null while nobody talks with it. */
    talk: { up: boolean; muted: boolean; works: boolean; level: number } | null;
    /** Whether what a microphone hears is kept. */
    mic: (about?: string) => boolean;
    /** Whether one is too loud. */
    tooLoud?: (about?: string) => boolean;
}

const pulse = (t: number, every: number) => 0.5 - 0.5 * Math.cos((2 * Math.PI * t) / every);
const beats = ({ beat }: Now) => (beat === null ? 0 : (1 - beat) ** 2);

/** The accent of the app is the assistant's colour here as it is there. */
export function talkLight({ t, talk }: Now): Rgb {
    if (!talk) return at(AMBER, REST);
    if (!talk.up) return at(AMBER, REST + (ON - REST) * pulse(t, 700));
    if (talk.works) return at(AMBER, REST + (ON - REST) * pulse(t, 1400));
    if (talk.muted) return at(RED, REST);
    // In steps: a room is never still, and a light that trembles says nothing.
    return between(at(AMBER, 0.8), WHITE, Math.round(Math.min(0.6, talk.level) * 10) / 10);
}

/** What a button that is pressed by a pad looks like. `track` and `part` say how what it is about is now. */
export function buttonLight(word: string, now: Now, track?: { colour: Rgb; mute: boolean; solo: boolean }, part?: boolean): Rgb {
    const on = (colour: Rgb, is: boolean) => at(colour, is ? ON : REST);
    switch (word.split('.')[0]) {
        case 'play': return on(GREEN, now.rolls);
        case 'record': return on(RED, now.records);
        case 'loop': return on(AMBER, now.loops);
        case 'click': return at(WHITE, now.clicks ? Math.max(REST, beats(now)) : REST / 2);
        case 'tap': return at(WHITE, Math.max(REST, beats(now)));
        case 'talk': return talkLight(now);
        case 'mic': {
            const about = word.includes('.') ? idOfName(word.slice(4)) : undefined;
            // Only what is wrong blinks.
            return now.tooLoud?.(about) ? on(RED, now.t % 300 < 150) : on(RED, now.mic(about));
        }
        case 'mute': case 'bring': return track ? on(track.colour, !track.mute) : at(WHITE, REST);
        case 'solo': return track ? on(track.colour, track.solo) : at(WHITE, REST);
        case 'section': return on(WHITE, part === true);
        default: return at(WHITE, REST);
    }
}

/** What one device is told: which card it is, and what each light is for. */
interface Lit {
    port: string;
    name: string;
    lights: DeviceLights;
    /** By the control: the button it presses, the card it plays or turns, and its colour. */
    jobs: Map<string, { word?: string; colour?: Rgb; plays?: string }>;
    said: Map<string, string>;
    /** By the knob: what it turns, and the output that says how far. */
    knobs: Map<string, { entry: Entry; output: string }>;
    /** By the pads of the drum channel alone, where it has keys beside them that send the same notes. */
    drums: boolean;
}

/** The notes the song plays on `card` after the tick `from` and up to `to`. */
export function playedBetween({ tracks, sources = {} }: Arrangement, card: string, from: number, to: number): { key: number; hard: number }[] {
    return tracks.filter((track) => track.ref === card && !track.mute).flatMap(({ clips }) => clips.flatMap((clip) => {
        const source = sources[clip.sourceId];
        if (clip.mute || source?.kind !== 'midi' || to < clip.startTick || from >= clip.startTick + clip.lengthTick) return [];
        const { startTick, sourceStart = 0, round, into = 0 } = clip;
        return source.notes.flatMap((note) => {
            let at = note.tick - sourceStart;
            if (round) {
                // In the round that `to` is in.
                at -= into;
                at += Math.floor((to - startTick - at) / round) * round;
            }
            const tick = startTick + at;
            return at >= 0 && at < clip.lengthTick && tick > from && tick <= to ? [{ key: note.pitch, hard: (note.vel ?? 64) / 127 }] : [];
        });
    }));
}

/** Follow the devices that have lights. Returns what lets go of them. */
export function attachDeviceLights(session: CoreSession, hub: Pick<CoreValueHub, 'subscribe'>): () => void {
    let lit: Lit[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    let gone = false;
    /** When a light was struck last, and how hard: `port n36`. */
    const struck = new Map<string, { t: number; hard: number }>();
    const held = new Set<string>();
    /** The pad a note of a card is played by, once a hand showed it: what stands between the two may turn one into another. */
    const padOf = new Map<string, string>();
    let last: { pad: string; t: number } | null = null;
    /** When every light was said last to those that forget. */
    let toldAll = 0;

    /** The first card with a lane that `output` of `id` leads to. */
    const led = (id: string, output: string): { card: string; talks: boolean } | undefined => {
        const { nodes, connections } = graphToday();
        const from = new Map<string, string[]>();
        for (const wire of connections.values()) if (wire.sourceNodeId !== id || wire.sourcePortId === output) from.set(wire.sourceNodeId, [...(from.get(wire.sourceNodeId) ?? []), wire.targetNodeId]);
        const seen = new Set([id]);
        let first: string | undefined;
        for (let row = from.get(id) ?? []; row.length;) {
            for (const card of row) {
                if (nodes.get(card)?.data[CORE_KIND_KEY] === 'audio.talkback') return { card, talks: true };
                if (cardTint(card)) return { card, talks: false };
                first ??= card;
                seen.add(card);
            }
            row = row.flatMap((card) => from.get(card) ?? []).filter((card) => !seen.has(card));
        }
        return first === undefined ? undefined : { card: first, talks: false };
    };
    const colourOf = (card: string): Rgb => {
        const tint = cardTint(card);
        return tint ? vivid(rgbOf(tintHex(tint))) : WHITE;
    };

    /** Which devices there are, and what is on them. */
    const look = () => {
        const { library, here } = useDevices.getState();
        const outputs = useCoreClock.getState().machines.map(({ port }) => port);
        const now: Lit[] = [];
        for (const node of graphToday().nodes.values()) {
            const { name, map = '', does = '' } = node.data as { name?: unknown; map?: string; does?: string };
            if (node.data[CORE_KIND_KEY] !== 'midi.in' || typeof name !== 'string') continue;
            const device = deviceOf(library, name);
            const port = portNamed(name, outputs);
            const lights = port ? lightsOf(device?.id, port) : undefined;
            if (!device || !lights || !port || !portNamed(name, here) || now.some((one) => one.port === port)) continue;
            const jobs: Lit['jobs'] = new Map();
            const put = (source: string, job: { word?: string; colour?: Rgb; plays?: string }) => {
                const read = readSource(source);
                if (read) for (const control of lightsAt(lights, read)) jobs.set(control, job);
            };
            // The pads play drums where some are there, else what the keys do.
            const drums = led(node.id, 'pads') ?? led(node.id, 'notes');
            if (drums) for (const [type, , source] of device.controls) if (type === 'pad') put(source, { colour: colourOf(drums.card), plays: drums.card });
            for (const [output, { source }] of readMap(map)) {
                const to = led(node.id, output);
                if (to) put(source, to.talks ? { word: 'talk' } : { colour: colourOf(to.card) });
            }
            const knobs: Lit['knobs'] = new Map();
            if (lights.rings) for (const [output, entry] of readMap(map)) {
                const read = readSource(entry.source);
                if (read && led(node.id, output)) for (const control of lightsAt({ all: lights.rings.all, channels: lights.channels }, read)) knobs.set(control, { entry, output: `${node.id}.${output}` });
            }
            for (const [word, source] of readDoes(does)) put(source, { word });
            const before = lit.find((one) => one.port === port);
            now.push({ port, name, lights, jobs, knobs, drums: device.controls.some(([type]) => type === 'keys'), said: before?.said ?? new Map() });
        }
        for (const one of lit) if (!now.some(({ port }) => port === one.port)) {
            letGo(one);
            // Pulled out with a pad down, it never says that this came up.
            for (const light of [...held, ...struck.keys()]) if (light.startsWith(`${one.port} `)) {
                held.delete(light);
                struck.delete(light);
            }
        }
        lit = now;
        follow();
        draw();
    };

    const tell = (port: string, messages: readonly string[]) => {
        // The engine takes so many at once.
        const all = messages.flatMap((message) => message.split(' '));
        for (let from = 0; from < all.length; from += MOST) void session.request(`lights ${quoteText(port)} ${all.slice(from, from + MOST).join(' ')}`);
    };
    const letGo = ({ port, lights, said }: Lit) => {
        if (said.size) tell(port, [...lights.all.map((control) => lights.say(control, OFF)), ...(lights.bye?.split(' ') ?? [])]);
    };

    /** How far each knob with a ring is turned, by the output it gives. */
    const turned = new Map<string, number>();
    const followed = new Map<string, () => void>();
    const follow = () => {
        const wanted = new Set(lit.flatMap(({ knobs }) => [...knobs.values()].map(({ output }) => output)));
        for (const [output, off] of followed) {
            if (wanted.has(output)) continue;
            off();
            followed.delete(output);
            turned.delete(output);
        }
        for (const output of wanted) if (!followed.has(output)) followed.set(output, hub.subscribe(output, (said) => {
            if (said !== undefined && Number.isFinite(Number(said))) turned.set(output, Number(said));
        }));
    };
    /** When a hand turned a knob last: it shows that itself. */
    const hand = new Map<string, number>();

    const reading = (): Now & { moves: boolean } => {
        const t = performance.now();
        const song = useArrangementStore.getState();
        const { talk, asks } = useAskStore.getState();
        const rolls = song.isPlaying;
        const beat = rolls ? (song.currentTick() / (song.arrangement?.ppq ?? 960)) % 1 : null;
        const loud = useTooLoud.getState();
        const works = talk !== null && asks.some((ask) => ask.id > talk.since && atWork(ask));
        return {
            t, rolls, beat, records: song.isRecording, loops: song.loopEnabled, clicks: song.clickEnabled,
            talk: talk && { up: talk.up, muted: talk.muted, works, level: Math.max(talk.hears(), talk.says()) },
            mic: (about) => micIsOn(about) && !talksAside(),
            tooLoud: (about) => (about ? loud.has(about) : loud.size > 0),
            moves: rolls || talk !== null || loud.size > 0,
        };
    };

    const draw = () => {
        clearTimeout(timer);
        if (gone) return;
        followSong();
        const now = reading();
        const tracks = useArrangementStore.getState().arrangement?.tracks ?? [];
        const part = now.rolls ? spanAt(useArrangementStore.getState().currentTick())?.location.id : undefined;
        let flashes = false;
        const again = now.t - toldAll > AGAIN_MS;
        if (again) toldAll = now.t;
        for (const one of lit) {
            if (again && one.lights.again) one.said.clear();
            const more: string[] = [];
            for (const control of one.lights.all) {
                const job = one.jobs.get(control);
                let colour: Rgb = OFF;
                if (job?.word) {
                    const about = job.word.slice(job.word.indexOf('.') + 1);
                    const track = job.word.includes('.') ? tracks.find(({ id, ref }) => (id ?? ref) === idOfName(about)) : undefined;
                    colour = buttonLight(job.word, now, track && { colour: colourOf(track.ref), mute: Boolean(track.mute), solo: Boolean(track.solo) }, part !== undefined && sectionOf(about)?.id === part);
                } else if (job) colour = at(job.colour ?? WHITE, REST);
                const hit = struck.get(`${one.port} ${control}`);
                if (job && hit) {
                    const left = held.has(`${one.port} ${control}`) ? 1 : 1 - (now.t - hit.t) / FLASH_MS;
                    if (left <= 0) struck.delete(`${one.port} ${control}`);
                    else {
                        flashes = true;
                        colour = between(colour, between(job.colour ?? WHITE, WHITE, 0.35), left * hit.hard);
                    }
                }
                const says = one.lights.say(control, colour);
                if (one.said.get(control) === says) continue;
                if (!one.said.size && one.lights.hello) more.push(one.lights.hello);
                one.said.set(control, says);
                more.push(says);
            }
            for (const control of one.lights.rings?.all ?? []) {
                const knob = one.knobs.get(control);
                const value = knob && turned.get(knob.output);
                if (knob && now.t - (hand.get(knob.output) ?? -Infinity) < LEFT_MS) continue;
                const says = one.lights.rings!.say(control, knob && value !== undefined ? partOf(knob.entry, value) : 0);
                if (one.said.get(`ring ${control}`) === says) continue;
                one.said.set(`ring ${control}`, says);
                more.push(says);
            }
            if (more.length) tell(one.port, more);
        }
        // With no lights there is nothing to look at again: a device that comes is drawn as it does (`look`).
        if (lit.length) timer = setTimeout(draw, now.moves || flashes ? FRAME_MS : CALM_MS);
    };

    /** A note of a card is heard: it is seen on the pad that would play it. */
    const heard = (one: Lit, node: string, key: number, hard: number) => {
        const light = padOf.get(`${node} ${key}`) ?? `${one.port} n${key}`;
        if (light.startsWith(`${one.port} `) && one.jobs.get(light.slice(one.port.length + 1))?.plays === node) struck.set(light, { t: performance.now(), hard: 0.3 + 0.5 * hard });
    };
    /** Where the song was when it was last looked at. */
    let songAt: number | null = null;
    /** What the song played since. */
    const followSong = () => {
        const { isPlaying, currentTick, arrangement } = useArrangementStore.getState();
        const now = isPlaying ? currentTick() : null;
        const from = songAt;
        songAt = now;
        // It went elsewhere: what lies between was not heard.
        if (from === null || now === null || !arrangement || now <= from || now - from > (arrangement.ppq ?? 960)) return;
        for (const one of lit) for (const card of new Set([...one.jobs.values()].flatMap(({ plays }) => plays ?? []))) {
            for (const { key, hard } of playedBetween(arrangement, card, from, now)) heard(one, card, key, hard);
        }
    };
    const strike = (light: string, hard: number) => {
        struck.set(light, { t: performance.now(), hard: 0.4 + 0.6 * hard });
        draw();
    };
    /** A note somebody plays on `node`: a card, or a keyboard that plays one. */
    const noted = (node: string, words: readonly string[]) => {
        const note = parseNote([...words]);
        if (note?.what !== 'on' || !note.velocity || isTriedOut(node)) return;
        const cards = [node, ...playedFrom(node).map(({ instrument }) => instrument)];
        const one = lit.find(({ jobs }) => [...jobs.values()].some(({ plays }) => plays !== undefined && cards.includes(plays)));
        const card = one && [...one.jobs.values()].find(({ plays }) => plays !== undefined && cards.includes(plays))!.plays!;
        if (!one || !card) return;
        if (last && performance.now() - last.t < SAME_MS) {
            padOf.set(`${card} ${note.key}`, last.pad);
            last = null;
        } else heard(one, card, note.key!, note.velocity);
    };
    const offs = [
        useDevices.subscribe((now, before) => { if (now.here !== before.here || now.library !== before.library) look(); }),
        useCoreClock.subscribe(look),
        followToday(look),
        useArrangementStore.subscribe((now, before) => {
            if (now.arrangement !== before.arrangement) look();
            else if (now.isPlaying !== before.isPlaying || now.isRecording !== before.isRecording || now.loopEnabled !== before.loopEnabled || now.clickEnabled !== before.clickEnabled) draw();
        }),
        useAskStore.subscribe((now, before) => { if (now.talk !== before.talk) draw(); }),
        onHeard((port, heard) => {
            if (heard.what === 'bend') return;
            const one = lit.find(({ name }) => hearsPort(name, port));
            const control = `${heard.what === 'note' ? 'n' : ''}${heard.number}`;
            if (!one || (one.lights.channels && !one.lights.channels.includes(heard.channel))) return;
            const knob = heard.what === 'cc' && heard.channel === (one.lights.channels?.[0] ?? heard.channel) ? one.knobs.get(control) : undefined;
            if (knob) {
                hand.set(knob.output, performance.now());
                return;
            }
            // What it did itself there is not what it was told.
            if (one.lights.wipes && heard.value === 0) one.said.delete(control);
            if (!one.jobs.has(control) || (one.drums && heard.what === 'note' && heard.channel !== 10)) return;
            const light = `${one.port} ${control}`;
            if (heard.value === 0) {
                held.delete(light);
                return;
            }
            held.add(light);
            if (heard.what === 'note') last = { pad: light, t: performance.now() };
            strike(light, heard.value);
        }),
        // Played elsewhere, and here: on a card, or by the keys of the computer.
        session.on('played', (node, words) => noted(node, words.split(' '))),
        session.on('noted', (line) => {
            const [, node, ...words] = line.split(/\s+/);
            if (node) noted(node, words);
        }),
        // Another engine does not know what they are.
        session.on('loaded', () => {
            for (const one of lit) one.said.clear();
            look();
        }),
    ];
    const leave = () => { for (const one of lit) letGo(one); };
    window.addEventListener('pagehide', leave);
    look();
    return () => {
        leave();
        gone = true;
        clearTimeout(timer);
        window.removeEventListener('pagehide', leave);
        for (const off of [...offs, ...followed.values()]) off();
    };
}
