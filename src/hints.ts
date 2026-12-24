/**
 * What the app's controls say about themselves — the one place hover words live.
 *
 * Each entry has a `hint` of a few words, shown in the bubble on hover or
 * focus, and, where a newcomer needs more, an `explain` of at most two short
 * sentences, shown in the explain panel ("?" or the `?` key). `keys` is the
 * shortcut, drawn as a keycap. The panels themselves carry almost no prose:
 * a control says what it is with a word, an icon or its own state, and the
 * explanation is here, one hover away.
 *
 * Rendered through oj-ui's `Hint` (or the `hint` prop of `Button`,
 * `IconButton`, `Chip` and `StatusPill`). Warnings a person must read before
 * acting never move here: they stay on the surface, in the fewest true words.
 */

import type { HintEntry } from '@openjammer/oj-ui';

export const HINTS = {
    // ── Top bar ─────────────────────────────────────────────────────────────
    undo: { hint: 'Undo', keys: 'Ctrl+Z', explain: 'Takes back the last change, on the canvas and in the song alike.' },
    redo: { hint: 'Redo', keys: 'Ctrl+Shift+Z', explain: 'Puts back what Undo took back.' },
    settings: { hint: 'Settings', explain: 'Audio devices, MIDI, keys, plugins and updates.' },
    project: { hint: 'Project', explain: 'The project this patch is saved in.' },
    offline: { hint: 'Offline', explain: 'Everything still works without the internet.' },

    // ── The dock below the canvas ───────────────────────────────────────────
    dock: { hint: 'Timeline', keys: 'Tab', explain: 'Pull it up or push it down. A quick throw opens or shuts it.' },

    // ── Transport pill ──────────────────────────────────────────────────────
    transportPlay: { hint: 'Play', explain: 'Starts and stops the transport.' },
    transportRecord: { hint: 'Record', explain: 'Records what you play, from the playhead.' },
    transportLoop: { hint: 'Loop', keys: 'L', explain: 'Plays what you just played over and over, or the chosen clips, or the whole song.' },
    transportClick: { hint: 'Click', explain: 'The metronome. Hold or right-click it for a count-in.' },
    transportTempo: { hint: 'Tempo', explain: 'Drag sideways to change it, click to type, or tap T in time.' },
    transportLink: { hint: 'Play in time with other programs', explain: 'Shares tempo, beat, play and stop with every program on this network that has Ableton Link on, such as Live.' },
    transportLeads: { hint: 'Play to its clock', explain: 'Its tempo is the song\'s, and its start and stop play and stop the song. Press again to have it play to the song instead.' },
    transportFollows: { hint: 'Have it play to the song', explain: 'It is sent the tempo, start and stop as a MIDI clock. Its own clock has to be set to MIDI or external.' },
    transportPosition: { hint: 'Position', explain: 'Click to type where to jump.' },

    // ── Arrangement and piano roll ──────────────────────────────────────────
    exportSong: { hint: 'Export' },
    master: { hint: 'Master', explain: 'One level for the whole song, and a ceiling it never gets past. Press again to go without.' },
    shareEffect: { hint: 'Reverb for all', explain: 'One effect that the chosen tracks share, or all of them. Choose its lane and drag the heads of the others for how much of each goes there.' },
    compare: { hint: 'Compare', explain: 'Hear the finished song in place of yours, as loud as yours. Press again for your own.', keys: 'C' },
    compareWith: { hint: 'Compare', explain: 'Choose a finished song to hear beside yours, as loud as yours. Or drop one here.' },
    masterGain: { hint: 'How loud', explain: 'Drag the line up or down; Shift for fine steps; double-click for 0 dB.' },
    masterLoudness: { hint: 'How loud the song is', explain: 'Of what was played so far. Streaming services play songs at about −14.' },
    markTool: { hint: 'Back to the hand', keys: 'V' },
    markRipple: { hint: 'Later clips move along', keys: 'R' },
    markStep: { hint: 'Letters put notes in', keys: 'Esc' },
    markSnap: { hint: 'Snapping is off', keys: 'Alt+G' },
    markGrid: { hint: 'Grid', keys: '[ ]' },
    keepInk: { hint: 'Keep', keys: 'Enter' },
    arrangementSections: { hint: 'Pull to move it with its music', explain: 'With Ctrl it leaves a copy. Double-click to rename. Alt+double-click to add a marker.' },
    laneNoTarget: { hint: 'Nothing to move', explain: 'This lane names a control the patch does not have. Pick one.' },
    clipRoll: { hint: 'Pull to repeat', explain: 'Pull the roll out and the clip comes again and again. A press lets one more off.' },
    clipEnd: { hint: 'Pull to change the length', explain: 'A press makes the clip one bar longer. It also grows by itself when you put a note behind its end.' },
    loopRoll: { hint: 'Unroll what you played', explain: 'The rounds this loop has played, with what you muted, played and turned. Pull them out into the song.' },
    leaveClip: { hint: 'Out of the clip', keys: 'Esc' },
    clipCropped: { hint: 'Cropped' },

    // ── Canvas ──────────────────────────────────────────────────────────────
    goInside: { hint: 'Go inside', keys: 'E', explain: 'Press the window or pinch into it. Pinch out, or press Q, to come back.' },
    addNode: { hint: 'Add a node', keys: 'Right click', explain: 'Right click anywhere on the canvas adds one there.' },
    cardName: { hint: 'Rename', explain: 'Double-click it.' },
    cardAsk: { hint: 'Ask about it', explain: 'Type or say what it should do.' },
    effectOnClips: { hint: 'On for all of the track', keys: '0', explain: 'Now only the clips that name it go through it.' },
    effectSwitch: { hint: 'Switch it off or on', keys: '0', explain: 'Off, the sound goes past it.' },
    cardDuplicate: { hint: 'Duplicate' },
    cardRemove: { hint: 'Remove', explain: 'Undo brings it back.' },
    cardUnplug: { hint: 'Unplug', explain: 'Pulls all of its cables out.' },
    cardGroup: { hint: 'Group', explain: 'Puts them into one node that you can go inside.' },
    cardUngroup: { hint: 'Ungroup' },
    morphEnd: { hint: 'Set this end', explain: 'Press it, then turn any dial: the fader takes the dial here. Press it again when done.' },
    cardLearn: { hint: 'Learn a control', explain: 'Then move a control in the plugin’s window: it comes onto the node.' },
    cardRestart: { hint: 'Start it again' },
    clipMute: { hint: 'Mute' },
    clipUnmute: { hint: 'Let it be heard' },
    clipFollows: { hint: 'Follow the tempo', explain: 'It goes faster or slower with the song and keeps its key.' },
    clipOwnSpeed: { hint: 'Its own speed' },
    clipTakes: { hint: 'Takes', explain: 'All of them lie open below: swipe over one to hear it there. The keys . and , go from take to take.' },
    takesKeep: { hint: 'Keep what is heard', explain: 'The rest of the takes goes.' },
    splitHere: { hint: 'Split here' },
    laneSend: { hint: 'How much goes there', explain: 'Drag the head of the track sideways; Shift for fine steps, double-click here for none.' },
    stretchAgain: { hint: 'Once more', explain: 'Right behind it. A part of all tracks makes the song longer; a part of some takes the place of what they play there.' },
    stretchOut: { hint: 'Take this time out', explain: 'The whole song closes up behind it.' },
    stretchCut: { hint: 'Cut at both ends' },
    stretchLoop: { hint: 'Loop' },
    laneLevel: { hint: 'Level', explain: 'Drag the head of the track sideways; Shift for fine steps, double-click here for 0 dB. All chosen tracks go along.' },
    laneGroup: { hint: 'Group', explain: 'One level and one set of effects for all of them. Or hold one track on the middle of another.' },
    groupFold: { hint: 'Fold', keys: 'E' },
    groupOpen: { hint: 'Open', keys: 'E' },
    laneArm: { hint: 'Record into it', explain: 'Then press Record beside Play.' },
    laneDisarm: { hint: 'No longer record into it' },
    keepMove: { hint: 'Keep it in the song', explain: 'The song turns the dial like this from now on.' },
    laneAutomation: { hint: 'Automation', explain: 'A line below the track, for its level or another dial to follow through the song.' },
    lineSteps: { hint: 'In steps', explain: 'The dial jumps from point to point.' },
    lineSmooth: { hint: 'Glide', explain: 'The dial glides from point to point.' },
    lineOff: { hint: 'Leave the dial alone', explain: 'The line stays, and the dial is yours again.' },
    lineOn: { hint: 'Turn the dial again' },
    linePutAway: { hint: 'Put away', explain: 'The song still follows it.' },
    notesOnGrid: { hint: 'Onto the grid' },
    notesChord: { hint: 'A chord on it', explain: 'Again to turn it over, for a seventh, a ninth, and the one note.' },
    notesChop: { hint: 'Chop along the grid' },
    notesJoin: { hint: 'Join', explain: 'The same note again and again becomes one. A tune is held from note to note.' },
    notesStretch: { hint: 'Slower or faster' },
    notesStrum: { hint: 'Strum', explain: 'Right begins with the lowest note, left with the highest.' },
    songKey: { hint: 'The song’s key', explain: 'Found from its notes until you set it.' },
    stayInKey: { hint: 'Only notes of the key' },
    findKey: { hint: 'Find it from the notes' },

    // ── Nodes and library ───────────────────────────────────────────────────
    bundleHandle: { hint: 'Wire them all', explain: 'Drag onto a node: each goes to the input of its name, or to the next free one that takes it.' },
    pluginWindow: { hint: 'Plugin window', explain: 'Opens or closes the plugin’s own window. Double-clicking the node does the same.' },
    pluginLatency: { hint: 'Latency aligned', explain: 'The engine delays the paths beside it to match.' },
    pluginUnconfined: { hint: 'Unconfined', explain: 'This plugin’s host runs without confinement.' },
    recorderSaved: { hint: 'Saved to project', explain: 'Kept beside the patch, and in the library.' },
    clipEffect: { hint: 'On this clip only', keys: 'Del', explain: 'A press shows its card.' },
    clipGain: { hint: 'How loud', explain: 'Drag the line up or down; Shift for fine steps; double-click for 0 dB.' },
    clipFade: { hint: 'Fade', explain: 'Drag along the clip; double-click for the next curve.' },
    samplerRoot: { hint: 'Root note', explain: 'The key that plays the sample at its own pitch. Scroll a semitone, click to type a MIDI number; -1 leaves it to the file.' },
    samplerClip: { hint: 'Drag to copy', explain: 'Drag onto the canvas, a track or another sampler. Drop another file here to replace it.' },
    samplerDrop: { hint: 'Drop to replace', explain: 'Drop another file here to play it instead.' },
    keysPedal: { hint: 'Pedal', keys: 'Space', explain: 'Holds the notes while it is down: the sustain output. Space is the pedal while this keyboard is on and shows its rows.' },
    allowMidi: { hint: 'Use MIDI devices', explain: 'The browser asks once. From then on a device you plug in is on the canvas, ready to play.' },
    noMidi: { hint: 'This browser has no MIDI', explain: 'Chrome, Edge and Firefox do, and so does the desktop app.' },
    deviceControl: { hint: 'Control', explain: 'Drag from it to what it should turn. Or hold a dial and move the control on the device.' },
    keysMode: { hint: 'Play with the computer’s keys', explain: 'On, the letters are notes, wherever you are. Esc switches it off, and they are shortcuts again. While playing, Shift and a number changes keyboard.' },
    keysRow: { hint: 'Play this row', explain: 'Only the rows you choose sound; the other letters stay shortcuts. With none chosen, all of them are one piano.' },
    cropStart: { hint: 'Start', explain: 'Drag to where the sample starts playing.' },
    cropEnd: { hint: 'End', explain: 'Drag to where the sample stops.' },
    cropWired: { hint: 'Wired', explain: 'A wire sets this edge. Unwire it to drag it.' },
    samplerEmpty: { hint: 'Choose or drop', explain: 'Choose a file, or drop a file, a take or a library sample here.' },
    samplerMissing: { hint: 'Not on this computer', explain: 'Its bytes are not here: drop the file or choose it.' },
    samplerNoSamples: { hint: 'No samples yet', explain: 'Add sounds in View > Library, or drop a file on the sampler.' },
    inputOpen: { hint: 'Listen' },
    inputRoute: { hint: 'Engine input', explain: 'The one input the engine hears, for the whole patch.' },
    inputLive: { hint: 'Hear what you sing while you sing it', explain: 'For headphones: a microphone that hears its own speakers howls.' },
    inputLatency: { hint: 'Input delay' },
    speakerRoute: { hint: 'Plays on', explain: 'Main follows the Audio settings. Another output plays this node alone, on this computer only.' },
    speakerAway: { hint: 'Its output is unplugged', explain: 'This node is silent until the device is back. The rest plays on.' },
    speakerLatency: { hint: 'Output delay', explain: 'How much later this output is heard than the patch is made.' },
    aboutKinds: { hint: 'Kinds', explain: 'The building blocks you can add to the canvas.' },
    loopRecord: { hint: 'Record', explain: 'Round after round, each a layer of its own, until you press again. A round in which you play nothing is not kept.' },
    loopWaiting: { hint: 'Waiting for the beat', explain: 'It begins on the next beat of the song. Press again to call it off.' },
    loopClose: { hint: 'Stop recording', explain: 'What was played goes round from here.' },
    loopFull: { hint: 'No room for another layer', explain: 'Take one away to record again.' },
    loopPlay: { hint: 'Play the loop' },
    loopStop: { hint: 'Stop the loop' },
    loopLength: { hint: 'How long a loop is', explain: 'Drag, scroll or type the seconds. Past 60 a loop is as long as what you play first.' },
    loopLengthSet: { hint: 'How long the loop is', explain: 'Every layer is as long as the first one. Clear the loop to choose another length.' },
    loopMute: { hint: 'Press to silence', explain: 'Drag it onto the canvas, a sampler or a track to play it there. The library has it too.' },
    loopUnmute: { hint: 'Press to hear' },
    loopDrop: { hint: 'Take this layer away' },
    loopClear: { hint: 'Clear' },
    recorderTake: { hint: 'Drag to play it', explain: 'Drag it onto the canvas, a sampler or a track to play it.' },
    librarySound: { hint: 'Hear it', explain: 'Press it, or walk with the arrows. Enter or a drag puts it to use; double-click its name to change it, and #word there tags it.' },
    libraryMissing: { hint: 'Not on this computer', explain: 'Press it to find the file.' },
    libraryEmpty: { hint: 'Drop sounds', explain: 'Drop sound files or a folder here, or press +.' },

    // ── Settings rows (their warnings stay on the row) ──────────────────────
    setOutput: { hint: 'Output', explain: 'Where the engine sends sound.' },
    setInput: { hint: 'Input', explain: 'What Audio In nodes hear.' },
    setVelocity: { hint: 'Key velocity', explain: 'How hard the keys of the computer play.' },
    setInstaller: { hint: 'Download installer', explain: 'For a clean reinstall, another platform, or a stale shortcut.' },
    setReport: { hint: 'Local log only', explain: 'Copy or save a local log. Nothing is uploaded.' },

    // ── Settings tabs: what each holds (the dialog header no longer says it) ─
    tabAppearance: { hint: 'Theme and density', explain: 'Theme and how much the instrument shows you by default.' },
    tabAudio: { hint: 'Devices and latency', explain: 'Devices, latency and the engine restart you choose the moment for.' },
    tabKeybindings: { hint: 'Every shortcut', explain: 'Every shortcut in OpenJammer, grouped by the surface it plays on.' },
    tabUpdates: { hint: 'Channel and installers', explain: 'Release channel, automatic updates and manual installers.' },
    tabAbout: { hint: 'Version and diagnostics', explain: 'Version, diagnostics and the source.' },

    // ── Empty node cards: a glyph and two words, the sentence here ──────────
    emptySong: { hint: 'Drop a song', explain: 'Drop a file or a library sound here, or press to choose one.' },
    songSupply: { hint: 'Find this song', explain: 'Its file is not on this computer. Drop it here, or press to choose it.' },
    songPlay: { hint: 'Play the song', explain: 'It comes in on the next line of the beat that plays. Where none plays, the beat starts with it.' },
    songWaits: { hint: 'Call it off' },
    songStop: { hint: 'Stop the song' },
    songTempo: { hint: 'Give the set this tempo', explain: 'At once while nothing plays, over four bars while something does.' },
    songHalf: { hint: 'Half the tempo' },
    songDouble: { hint: 'Twice the tempo' },
    songPlace: { hint: 'Where in the song' },
    songLoop: { hint: 'Go round', explain: 'From the beat it is on. Press again and the song goes on.' },
    emptySampler: { hint: 'Drop a sample', explain: 'Drop a file, a clip or a library sample here.' },

    // ── The Picture card (generator kinds) ──────────────────────────────────
    pictureEmpty: { hint: 'No picture yet', explain: 'Describe a picture below and press Make.' },
    workflowEmpty: { hint: 'Nothing made yet', explain: 'Press Make. It runs in your ComfyUI.' },
    workflowInside: { hint: 'Open in ComfyUI', keys: 'E', explain: 'Its own canvas, right here. Save there and this node follows.' },
    workflowSave: { hint: 'Save in ComfyUI', explain: 'The node uses what is saved.' },
    workflowMissing: { hint: 'Missing in ComfyUI', explain: 'Open this workflow in ComfyUI, which offers to get them.' },
    picturePrompt: { hint: 'What to make', keys: 'Enter', explain: 'Enter makes the picture. Shift+Enter starts a new line.' },
    // A wired prompt's link mark: `{from}` is the output the words come from.
    pictureWired: { hint: 'Words from {from}', explain: 'A wire brings these words. Change them where they come from; Enter here makes the picture.' },
    pictureMake: { hint: 'Make', keys: 'Enter', explain: 'Makes the picture. With the same words, it makes another take.' },
    pictureNoWords: { hint: 'Describe a picture first', explain: 'Type what to make, then press Make.' },
    pictureBusy: { hint: 'Making', explain: 'Seconds so far. The last picture stays until the new one comes.' },
    pictureQueued: { hint: 'Queued', explain: 'This generator is making another picture first. This one comes next.' },
    pictureStop: { hint: 'Stop', explain: 'Stops this picture. The last one stays.' },
    pictureLive: { hint: 'Live', explain: 'Makes a new picture by itself a moment after its words or settings stop changing.' },
    pictureLiveOn: { hint: 'Live is on', explain: 'Makes a new picture by itself a moment after its words or settings stop changing. Click to stop.' },
    pictureLiveUnkept: { hint: 'Not saved', explain: 'This change of Live holds until the patch closes: it could not be saved on this computer. Click twice to try again.' },
    // A node that feeds a generator waiting for a press: one small Make on it.
    makeDownstream: { hint: 'Make', keys: 'Enter', explain: 'Makes what this feeds, with the changes made here.' },
    // A node written in kind.sig (`CoreWritten.tsx`): its one pill, and its source shown in place of its face.
    writtenAllow: { hint: 'Allow this node', keys: 'Enter', explain: 'The assistant wrote it. It runs once you allow it.' },
    writtenSource: { hint: 'Its source', keys: 'E', explain: 'What this node is written in. Ctrl+Enter saves; it plays once allowed again. Q leaves.' },
    writtenBuildError: { hint: 'Doesn’t build', explain: 'Its source has an error. Press to see the line.' },
    writtenStopped: { hint: 'Stopped', explain: 'It took too long or too much memory while playing, so the engine stopped it.' },
    // Rust for nodes the assistant writes in Rust: the assistant's message while it waits, and the Settings row (`CoreRustRow.tsx`).
    rustInstalling: { hint: 'Installing Rust', explain: 'The assistant waits for it, then writes its node.' },
    setRust: { hint: 'Rust compiler', explain: 'For nodes the assistant writes in Rust. It lives in the app’s own folder.' },
    setRustUnfenced: { hint: 'Not fenced in', explain: 'On this computer the Rust compiler runs with your rights. Allow only nodes you trust.' },
    setRustInstall: { hint: 'Install Rust', explain: 'About 700 MB, from rust-lang.org.' },
    setRustCancel: { hint: 'Cancel', explain: 'Stops the install and removes what it fetched.' },
    setRustRemove: { hint: 'Remove Rust', explain: 'Nodes written in Rust no longer build until it is installed again.' },
    // A refused Install, Cancel or Remove: the app's sentence is its explain.
    setRustRefused: { hint: 'Not done' },
    // The generator mark's hover, for a kind that sends what it is given away or uses a plan: `{service}` is filled in.
    pictureSends: { hint: 'Sends to {service}.' },
    pictureCosts: { hint: 'Uses your plan.' },
    pictureCostsPaid: { hint: 'Each picture is paid.' },
    pictureCostsCounted: { hint: 'Each picture counts as a run.' },
    pictureSquare: { hint: 'Square', explain: 'The next picture is square.' },
    pictureWide: { hint: 'Wide', explain: 'The next picture is wider than tall.' },
    pictureTall: { hint: 'Tall', explain: 'The next picture is taller than wide.' },
    pictureMore: { hint: 'More settings', explain: 'Model, server, size and everything else this generator takes.' },
    pictureGenerator: { hint: 'Generator', explain: 'Choose another generator. The words and wires stay.' },
    pictureGrant: { hint: 'Not allowed yet', explain: 'This generator runs a program on this computer. Allow it once with the command, then press Make.' },
    pictureCopy: { hint: 'Copy the command' },
    pictureAllow: { hint: 'Runs {program} on this computer.' },
    pictureCopyGrant: { hint: 'Copy the command that allows it', explain: 'This generator runs a program on this computer. Paste the command in a terminal once, then press Enter here.' },
    pictureOut: { hint: 'No picture', explain: 'Wire a picture into it.' },
    videoHold: { hint: 'Hold this frame', explain: 'The picture stands still until you press again.' },
    videoHeld: { hint: 'Go on live' },
    videoFrom: { hint: 'Comes from', explain: 'A webcam, or a program that sends its picture, such as OBS.' },
    videoNone: { hint: 'Nothing sends video', explain: 'Plug in a camera, or start the video output of another program.' },
    videoCamera: { hint: 'No camera', explain: 'Plug one in, and let this page see it.' },
    videoPage: { hint: 'In the desktop app', explain: 'A page reaches no other program.' },
    videoOut: { hint: 'Nothing to send', explain: 'Wire a picture into it. Other programs find it by the name below.' },
    lyrics: { hint: 'The words of the song', explain: '[5] before a line is the bar it starts in, [5.3] its third beat, [0:12.5] a time. Lines without one follow on.' },
    videoName: { hint: 'Its name in other programs' },
    videoSeen: { hint: 'Another program shows it' },
    // Reference slots, above the words: each is the input socket of one reference.
    pictureRefAdd: { hint: 'Add a reference', keys: 'Enter', explain: 'Drop or paste a photo on the card, or press to choose one. It becomes a Photo node, wired in here.' },
    pictureRef: { hint: 'Reference', keys: 'Delete', explain: 'A picture this generator starts from. Drag it onto another Picture to use it there too.' },
    pictureRefOutside: { hint: 'From outside the group', explain: 'A port of the group feeds it. Change it where the group is.' },
    pictureRefRemove: { hint: 'Remove reference', keys: 'Delete', explain: 'Unwires it. A photo added here goes too, unless something else uses it.' },
    pictureRefReading: { hint: 'Reading the photo', explain: 'Nothing is made until it is read.' },
    pictureRefFailed: { hint: 'Cannot read it', explain: 'Nothing was wired. Try a PNG or a JPEG.' },
    // The takes strip, under the picture.
    pictureTake: { hint: 'Back to this take', keys: 'Enter', explain: 'Brings back its picture and its words, at no cost. Drag it out to start from it.' },
    pictureTakeShown: { hint: 'Shown now', explain: 'The take the picture shows. Drag it out to start from it.' },
    pictureTakeGone: { hint: 'Its photo is gone', explain: 'The photo it was made from is no longer beside the patch, so it cannot come back for free.' },
    pictureTakeChanged: { hint: 'Its inputs changed', explain: 'Something it was made from that is wired in, or fed from outside the group, holds something else now, so it cannot come back for free.' },
    pictureStudio: { hint: 'Open in Studio', explain: 'This generator alone, as large as the window. What you make there is here too.' },
    // Studio: one generator and its pictures, the same patch with no nodes shown.
    studioEmpty: { hint: 'No picture yet', explain: 'Describe a picture below and press Make. Drop a photo anywhere to start from it.' },
    studioCount: { hint: 'Takes per Make', keys: '↑ ↓', explain: 'Make makes this many takes, one after another. Stop ends the row.' },
    studioComing: { hint: 'Coming', explain: 'A take of this row. It is made when the one before it is done.' },
    studioGenerator: { hint: 'Show this generator', explain: 'Each generator of the patch, with the picture it shows now.' },
    studioAdd: { hint: 'Another generator', explain: 'Adds a generator to the patch, beside the others. It makes nothing until you press Make.' },
    studioWeb: { hint: 'Pictures need the desktop app', explain: 'The engine in a page runs no generator. The desktop app does.' },
    studioWaiting: { hint: 'Waiting for the engine', explain: 'Studio shows the patch once the engine has said what it holds.' },
    studioNone: { hint: 'No generator here', explain: 'This engine has no generator kind. The desktop app ships ChatGPT and Gemini.' },
    // A Photo node (`picture.file`).
    photoEmpty: { hint: 'Drop a photo', keys: 'Enter', explain: 'Drop, paste or choose a PNG or a JPEG. It is kept beside the patch.' },
    photoReplace: { hint: 'Replace', keys: 'Enter', explain: 'Drop, paste or choose another photo.' },
    // A dropped file waiting for the add-on that opens it.
    addonAlways: { hint: 'Never ask again', explain: 'From now on a dropped file brings what it needs by itself.' },

    // The card of a plugin that is not on this computer, and that the app can fetch.
    pluginGet: { hint: 'Get it', keys: 'Enter', explain: 'A free plugin this song uses. It is downloaded and checked, then the node plays.' },

    // ── Export ──────────────────────────────────────────────────────────────
    exportFormat: { hint: 'Format', explain: '24-bit WAV or FLAC at 44.1 or 48 kHz is what streaming services want.' },

    // ── Explain mode ────────────────────────────────────────────────────────
    explain: {
        hint: 'Explain',
        keys: '?',
        explain: 'Point at anything to read what it does here. Press ? again to close.',
    },

    // ── Share ───────────────────────────────────────────────────────────────
    share: { hint: 'Share', explain: 'Who is on this patch, and the links that bring someone else in.' },
    shareHere: { hint: 'People here', explain: 'Everyone editing this patch right now. Each colour is one person.' },
    shareLink: {
        hint: 'Link to this engine',
        explain: 'Opens this patch in another window or browser on this computer.',
    },
    shareCanvasLink: {
        hint: 'Link to the engine’s canvas',
        explain: 'Opens the engine’s own canvas in a browser on this computer.',
    },
    remote: {
        hint: 'Another computer',
        explain: 'Edit this patch with someone on another computer. Each of you plays and hears your own engine.',
    },
    remoteInvite: { hint: 'Invite', explain: 'Makes an invitation to send them in any chat. They paste it, and send back an answer.' },
    remoteJoin: { hint: 'Join', explain: 'Paste the invitation they sent you, and send back the answer it makes.' },
    remoteInvitation: { hint: 'Your invitation', explain: 'Send this to them in any chat.' },
    remoteAnswerIn: { hint: 'Their answer', explain: 'Paste the answer they send back, then Link.' },
    remoteAnswerOut: { hint: 'Your answer', explain: 'Send this back to them. The link opens once they paste it.' },
    remoteWaiting: { hint: 'Waiting', explain: 'Waiting for the other page to answer, or comparing your two copies of the patch.' },
    remoteLinked: { hint: 'Linked', explain: 'Edits of the patch and its layout go both ways. Notes you play stay on your computer.' },
    remoteLost: { hint: 'Link lost', explain: 'The other page left or the connection dropped. Invite again to relink.' },
    remoteHold: {
        hint: 'Hold unpinned kinds',
        explain: 'Keeps the other computer from running plugin code on yours until you let that kind through.',
    },
    remoteTravels: {
        hint: 'What travels',
        explain: 'Only edits, who is here and missing samples travel; what you take is saved on this computer. Generators stay each person’s own.',
    },
    remoteDropped: { hint: 'Dropped', explain: 'Only edits, presence and missing samples are taken; anything else is dropped, and so is an edit of a generator: only you change those.' },
    remoteHostOnly: { hint: 'Not taken', explain: 'A generator runs with the keys and plan of the computer it is on, so each person adds and changes only their own. Your edit stays in your copy.' },
    remoteRefused: { hint: 'Refused', explain: 'A refused edit is not sent again. A sample is asked for again a few times.' },
    remoteUnsent: { hint: 'Not sent', explain: 'An edit with a line break or another control character, or a very long one, cannot travel.' },

    // ── The engine in a page (`?core=web`) ───────────────────────────────────
    pageCannot: {
        hint: 'In a browser',
        explain: 'A page has no sound card, input, plugin or network kind, records no sound, and learns no control. The desktop app has them.',
    },
    pageRename: { hint: 'Rename', explain: 'The project in this browser. Every edit is kept as you make it, with its versions.' },
    pageVersions: { hint: 'Versions', explain: 'Every edit is kept. Choose a version to go back to it, or to name it.' },
    pageReadOnly: { hint: 'Open in another tab', explain: 'Another tab has this project open: edit it there.' },
    pageRecording: { hint: 'Recording', explain: 'Stop recording to go back to a version.' },
    pageNotSaved: { hint: 'Not saved', explain: 'This browser keeps no files for the page, so edits last until it closes.' },
    pageNoEngine: { hint: 'No engine', explain: 'The engine in this page did not start.' },
    pageReload: { hint: 'Reload', explain: 'This page and its engine are of different builds. A reload brings both of one build.' },
    pageUpdate: { hint: 'Update', explain: 'A new version is ready. The page reloads, so take it at a break.' },
    pageOldSong: { hint: 'Bring in the old song', explain: 'As a new project. The old one is left as it is.' },
    pageSoundLoading: { hint: 'Loading', explain: 'Its sound is on its way. Once here it stays, with no network too.' },
    pageSoundFailed: { hint: 'Not loaded', explain: 'Its sound could not be fetched. The page tries again by itself.' },
    pageOutput: { hint: 'This browser', explain: 'A page plays on the system’s sound output: choose it in the system’s sound settings.' },

    // ── Dialogs ─────────────────────────────────────────────────────────────
    dialogRetry: { hint: 'Load again', explain: 'This dialog did not load. Everything else still runs.' },

    // ── Low latency: what each check means ──────────────────────────────────
    llgInterface: { hint: 'An interface, by its name', explain: 'The first device whose name suggests an audio interface. One is the biggest step to low latency.' },
    llgSound: { hint: 'The engine plays on a card', explain: 'Whether the engine has a sound card to play on.' },
    llgLatency: { hint: 'Estimated delay', explain: 'The engine’s or browser’s estimate, with the input’s share when one is open. Under 10 ms you will not feel it; from 20 ms you will.' },
    llgCheck: { hint: 'Run the checks again' },
    llgDocs: { hint: 'Opens the docs', explain: 'Drivers, buffer sizes and system settings for your computer, in the OpenJammer docs.' },

    // ── Report a problem: what each part holds ───────────────────────────────
    reportApp: { hint: 'Version, build, channel', explain: 'The app’s version and build, desktop or browser, and which engine runs.' },
    reportSystem: { hint: 'OS, CPU, browser', explain: 'The operating system, processor type, memory, language and user agent.' },
    reportEngine: { hint: 'Connection, Safe Mode', explain: 'The engine’s protocol, whether it is connected, restarts and Safe Mode.' },
    reportAudio: { hint: 'Devices, latency, dropouts', explain: 'Output and input names, sample rate, buffer, latency, round trip and dropouts, and the devices found. A device name can carry your name.' },
    reportMidi: { hint: 'MIDI inputs by name', explain: 'The MIDI inputs found, and how many notes came late. An input’s name can carry your name.' },
    reportPlugins: { hint: 'Plugins by name', explain: 'The plugins in the patch with format and state, and those found on this computer.' },
    reportKinds: { hint: 'Kinds in use', explain: 'How many kinds there are, and which ones the patch uses. Your own kinds are counted, not named.' },
    reportPatch: { hint: 'Counts, not content', explain: 'How many nodes and wires. No values, names or notes, and never the patch’s name.' },
    reportSettings: { hint: 'Latency, keyboard mode', explain: 'Low latency, the chosen latency and devices, and the keyboard mode.' },
    reportErrors: { hint: 'Faults, errors, warnings', explain: 'Engine and plugin faults, the errors the app showed in fixed words (the others are counted), and the last warning and error lines of the log, cleaned, even with Log off.' },
    reportLog: { hint: 'Last 80 log lines', explain: 'The app’s recent log, with home paths from ~ and keys left out.' },
    reportAll: { hint: 'Every part on or off' },
    reportSend: { hint: 'Opens a GitHub issue', explain: 'Opens a new issue with this text in your browser. You post it there.' },
    reportSendLong: { hint: 'Copies, then opens GitHub', explain: 'Too long for a link: Send copies the report, and you paste it into the issue.' },
    reportCopy: { hint: 'Copy the text' },
    reportOpenIssue: { hint: 'Opens the issue on GitHub', explain: 'Send could not open it: your browser blocked the new tab, or it was closed.' },
    reportReading: { hint: 'Reading the engine…' },
} as const satisfies Record<string, HintEntry>;

/**
 * The inputs a generator keeps under More on the Picture card, by port name:
 * a few words each. A kind's input not named here shows its name alone.
 */
export const PICTURE_INPUT_HINTS: Readonly<Record<string, HintEntry>> = {
    model: { hint: 'Model', explain: 'The model\'s name at the service.' },
    wait: { hint: 'Longest wait', explain: 'Seconds before the picture is given up.' },
    negative: { hint: 'What to keep out' },
    checkpoint: { hint: 'Model file on the server', explain: 'Empty: Make lists the ones the server has.' },
    steps: { hint: 'Sampler steps' },
    cfg: { hint: 'How closely it follows the words' },
    strength: { hint: 'How much a picture in changes', explain: '0 keeps it, 1 makes a new one.' },
    workflow: { hint: 'Your own workflow', explain: 'A file in the kind\'s workflows folder, named without .json.' },
    server: { hint: 'ComfyUI server', explain: 'Its address. This computer\'s unless set.' },
    size: { hint: 'Short side', explain: 'The shape gives the long side. 512 for SD 1.5, 1024 for SDXL and Flux.' },
    width: { hint: 'Exact width', explain: '0: from the shape. Set, the shape is not used.' },
    height: { hint: 'Exact height', explain: '0: from the shape. Set, the shape is not used.' },
    seed: { hint: 'First take\'s seed', explain: 'Each take adds one.' },
    url: { hint: 'Service address', explain: 'Your OpenAI key goes only to api.openai.com. OJ_IMAGES_KEY goes only to OJ_IMAGES_URL.' },
};
