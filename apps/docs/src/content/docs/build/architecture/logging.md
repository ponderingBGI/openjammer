---
title: Logs and problem reports
description: Where OpenJammer logs, and what a problem report holds.
sidebar:
  order: 2
---

Logs stay on your computer. Nothing is sent unless you send a report.

## In the app

The **DevLog** (Ctrl/Cmd+Shift+L) lists recent lines from the interface and the engine. You can filter by level and by part, and search. The engine's lines are under `core`.

In code, log through `src/utils/log.ts`. A lint rule refuses a raw `console.*`.

## On disk

The desktop app writes a file a day, `openjammer.ndjson.<date>`, in its log folder: one JSON object a line, with what the engine printed. `OJ_LOG` sets how much, for example `OJ_LOG=core=debug,info`.

The engine's audio path does not log. It counts. When the sound card ran dry, every client hears `underrun`, and **Audio health** (Ctrl/Cmd+Shift+H) shows how often.

## Reporting a problem

**Report a problem** in the Ctrl/Cmd+K list gathers the version, the system, the state of the sound and recent log lines. It takes out keys, home folders and local addresses, shows you the whole text, and opens a GitHub issue with it.
