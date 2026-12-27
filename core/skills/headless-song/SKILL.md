---
name: headless-song
description: Create, edit, inspect, listen to (offline audio analysis), undo, and export complete multi-instrument OpenJammer songs headlessly in a terminal or Linux cloud container without a browser or sound card.
---

# Headless / Cloud Song Creation in OpenJammer

Use `openjammer-agent --patch <song.oj>` (or `OPENJAMMER_PATCH=<song.oj>`) to build complete songs in any terminal, CI runner, or cloud Linux VM — no browser window, GUI, or audio hardware needed.

## Quick start (CLI one-shot or persistent MCP)

### Persistent MCP server (recommended for multi-turn iteration + full undo)

Start `openjammer-agent --patch /path/to/song.oj` (with no tool argument) as an MCP stdio server. It creates `song.oj` if missing, spawns one warm headless `oj serve` on the null clock (`--device null --muted`), and keeps full multi-step `undo` across turns:

```json
{
  "mcpServers": {
    "openjammer": {
      "command": "openjammer-agent",
      "args": ["--patch", "/path/to/song.oj"]
    }
  }
}
```

### One-shot CLI workflow

For fast repeated CLI calls, optionally keep a headless daemon running (`oj serve song.oj --ws 127.0.0.1:0 --device null --muted`) — `openjammer-agent --patch song.oj` automatically detects `<song.oj>.ws` and reuses it without respawning `oj`.

```bash
# 1. Compose a multi-instrument song in one atomic edit (creates song.oj if new)
openjammer-agent --patch song.oj edit - <<'EOF'
tempo 112
key D minor
section 1 4 Verse
section 5 8 Chorus

node drums audio.drums
node bass audio.poly
node keys audio.poly
node lead audio.pluck
node lp audio.lowpass cutoff=1400

wire drums.audio -> out.audio
wire bass.audio -> out.audio
wire keys.audio -> lp.audio
wire lp.audio -> out.audio
wire lead.audio -> out.audio

track beat -> drums
track low -> bass
track pad -> keys
track mel -> lead

drums beat 1 x8 | kick x-----x- snare --x---x- hat xoxoxoxo
notes low 1 x2 D2:4 | Bb1:4 | F2:4 | A1:4
chords pad 1 x2 1.5!78 1!66 1.5!72 | Dm9 | Bbmaj7 | F/A C7 | A7
notes mel 5 A4:0.5 G4:1 A4:0.5 C5:1 D5:1 | E5:2 D5:1 C5:1 | F5:2 E5:1 D5:1 | A4:4
automate lp.cutoff 1=800 5=2400 8=3200
set low.gain -3
set pad.gain -6
EOF

# 2. Inspect patch, song, sections, or specific bars
openjammer-agent --patch song.oj look song
openjammer-agent --patch song.oj look song Chorus

# 3. Listen offline (renders WAV on offline clock -> LUFS, peak, 6-band spectrum, bar-by-bar dB)
openjammer-agent --patch song.oj listen
openjammer-agent --patch song.oj listen each=true
openjammer-agent --patch song.oj listen from=Chorus only=mel

# 4. Export finished WAV or FLAC beside song.oj
openjammer-agent --patch song.oj export_song format=wav bits=24 rate=48000
```

## Standalone `oj render` slicing

When rendering stems or sections directly with the Rust `oj` CLI:

```bash
oj render song.oj --song --from 4 --until 32 --only low --tail 1.5 --bits 24 --out bass-chorus.wav
```

## Notes for cloud containers

- Pass `--oj /path/to/oj` or set `OJ_BIN=/path/to/oj` if `oj` is not on `PATH`.
- Pass `--samples /path/to/samples` (repeatable) or set `OPENJAMMER_SAMPLES` to enable headless `find` over local `.wav`/`.flac`/`.ogg`/`.mp3` libraries (supports BPM ranges like `120-128`, musical keys like `Am`, `loop`, and timbre synonyms like `warm pad` or `echo`).
- Set `OPENJAMMER_LISTEN_OUT=/path/to/dir` if you want headless `listen` calls to also save their rendered WAV files to disk.
- Headless `openjammer-agent` automatically sets `OJ_FOREGROUND=1` so offline renders and kind compilation are not starved at `nice +19` on shared cloud/CI hosts.
