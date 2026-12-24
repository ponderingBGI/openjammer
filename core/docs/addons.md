# Add-ons

Openjammer starts with little: keys, one voice, the sound in and out, a mixer and the timeline. The rest are add-ons a person adds and takes away. Each is one file, `addons/<id>/addon.oj`:

```
addon soundfonts
title SoundFonts
says  Play SoundFont instruments
kind  audio.soundfont
opens .sf2 audio.soundfont.font
```

`addon` comes first and is the folder's name; `title` and `says` are required. `kind <id>` names a kind it brings, `plugins clap|vst3|au` a plugin format, `surface <name>` a part of the app that is no node. `opens <ending> <kind>.<input> [like=<word>]` makes a dropped file a node with its bytes in that input (`like=` when the ending is not enough: `comfyui-workflow`, or `comfyui-picture`, which counts only while its add-on is on; `plugin` in place of the input for a plugin file, `workflow` for a ComfyUI workflow, which becomes a kind, `song` for notes, which become tracks). `start` is on from the first run, `stays` always on. `only desktop` is for one that does not work in a page; one with a plugin format or a worker kind is so by itself. Every shipped kind is in exactly one add-on, and a test says so when a new one is not. What a dropped file needs is added by itself; only for an add-on that does not work in a page, because it runs another program or a service, the person is asked first. A plugin format is added without a question: installing a plugin asks by itself.

```bash
oj addons [--json]            # each add-on, and whether it is on
oj addon add soundfonts       # or remove
oj addon always on            # never ask before adding what a dropped file needs
```

A patch runs with whatever it uses, whether its add-on is on or not. In the engine, being off changes one thing: a served patch's `scan` looks only for the plugin formats that are on (`oj plugins scan` looks for all). What is on is this computer's, never the patch's: `add <id>`, `remove <id>` and `always` lines in `OJ_ADDONS`, or `~/.config/openjammer/addons`. The locked trust mode changes none.
