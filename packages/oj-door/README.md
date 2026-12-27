# Openjammer for your own agent

Claude, Codex or any other MCP client works in the Openjammer that is open on your computer: openjammer.app in your browser, or the desktop app.

In Openjammer: Ctrl+K, "Who does the asking", "Use my own agent". The desktop app hands over the program it carries (`~/.openjammer/for-agents`). By hand:

**Claude Desktop:** download [openjammer.mcpb](https://openjammer.app/agent/openjammer.mcpb) and open it.

**Claude Code:**

```bash
claude mcp add openjammer -- npx -y https://openjammer.app/agent/openjammer-agent.tgz
```

**Codex:**

```bash
codex mcp add openjammer -- npx -y https://openjammer.app/agent/openjammer-agent.tgz
```

Then ask it for something: "make me a warm bass I can play". Openjammer asks once whether to let it in.

## What it can reach

The patch and the song that are open, playing and pausing, the sound settings, which add-ons are at hand, and export. In the desktop app it can also write a new node, which plays only after you allow it. It reads no files. Every change to the patch or the song is one step of undo.

The program listens on your computer only (`127.0.0.1`, ports 47800 to 47807) and answers only Openjammer's own pages. If you tell Openjammer to always let an agent in, it knows the agent again by a key that the program keeps in `~/.openjammer/door-key.pem`. Your browser may ask whether openjammer.app may reach programs on this computer: that is this.

## Stop it

Stop it in Openjammer, or remove it from your agent: in Claude Desktop under Settings, Extensions; `claude mcp remove openjammer`; `codex mcp remove openjammer`.

## Headless / cloud mode (no browser or sound card)

Pass `--patch <song.oj>` (or set `OPENJAMMER_PATCH=<song.oj>`) to run `openjammer-agent` directly against a local `.oj` file via headless `oj serve` — no browser, GUI, or audio hardware required:

```bash
# One-shot CLI authoring, discovery, offline listening analysis, and export
openjammer-agent --patch song.oj --samples ~/Samples find 'warm pad 120-128 Am'
openjammer-agent --patch song.oj edit - < song.txt
openjammer-agent --patch song.oj look song
openjammer-agent --patch song.oj listen
openjammer-agent --patch song.oj export_song format=wav bits=24

# Persistent headless MCP server (keeps one warm engine + full undo)
openjammer-agent --patch song.oj
```

Pass `--oj /path/to/oj` (or `OJ_BIN`) when `oj` is not on `PATH`, and `--samples <dir>` (or `OPENJAMMER_SAMPLES`) to index local sample folders for headless `find`. If `<song.oj>.ws` is already served by a running `oj serve`, `openjammer-agent` attaches to it automatically.

## Work on it

`bun run build:door` writes both downloads to `public/agent/`; `bun run build` does it too. Set `OPENJAMMER_URL=http://localhost:5173` for the agent to open your development server.
