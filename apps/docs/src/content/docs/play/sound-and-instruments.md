---
title: Instruments & sound
description: Instruments that play at once, and how to bring your own.
sidebar:
  order: 1
---

Drop an instrument on the canvas, wire a keyboard to it, wire it to a speaker, and play. There is nothing to download.

## Built-in voices

An Instrument draws its sound itself, in sixteen families:

| | |
|---|---|
| Keys | keys, piano, e-piano, organ |
| Mallets and bells | mallet, bell |
| Plucked | pluck, bass |
| Orchestra | strings, brass, reed, flute |
| Synth | lead, pad |
| Other | percussion, world |

Its picker finds a family by the name of any of 133 instruments: "Church Organ" gives you the organ. Two instruments of one family sound the same.

There is also a plucked string, modelled note by note.

## Bring your own

- **Samples.** Drop a sound file on a Sampler. It takes up to eight, spread over the keys.
- **Songs.** Drop a song on the canvas and press its button. Where nothing plays yet, the beat starts with it, in its tempo; else it comes in on the next phrase. Pull a bar line onto the hit where the beat was heard wrong.
- **From a beat into a song.** While something plays, pull the button of a song to the right, as far as the bars the change shall take: 4, 8, 16 or 32. On the next phrase the song comes in and what played goes, the basses change hands half way, and the set ends in the song's own tempo, or stays in the one it shares with other programs. The Decks card that appears shows what is heard. Press a row there to bring it in.
- **SoundFonts.** Drop an `.sf2` on a SoundFont node and pick a program.
- **Plugins**, in the desktop app: CLAP and VST3, and AU on macOS.
- **Your own node.** Write one, or ask the assistant to: [Create a node](/openjammer/build/create-a-node/).

## If you hear nothing

A patch that sounds is **Keyboard → Instrument → Speaker**. Check both cables, and that the speaker is not muted. In a browser, click once: a page may not play before that.

Then open the **DevLog** (Ctrl/Cmd+Shift+L) and look for warnings, or, in the desktop app, ask the [assistant](/openjammer/play/troubleshooting-with-the-ai/).
