---
title: Troubleshooting with the AI
description: Ask why there is no sound, and the assistant looks and fixes it.
sidebar:
  order: 2
---

When something breaks in the middle of a session, you should not have to leave
it to find out why. Point at the node that is quiet, press **Ctrl/Cmd+K**, and
ask: *"why is this silent?"*

The assistant can look at what you cannot see at a glance: what the node is
wired to, whether it reaches a speaker, how loud it is right now, which sound
card is in use, and what the engine reported lately. Then it fixes the cause:
a missing wire, a level at zero, the wrong output device.

You can go on playing while it works. A change to the canvas is one
**Ctrl+Z**. A change to the sound card's settings is not part of undo; ask for
the old one back.

It works in the browser and in the desktop app. The first time, it asks who
pays: sign in with OpenRouter, or paste a key of your own.

What it reads goes to the service you signed in to, together with your words
and the patch. The issue reporter is separate, and shows you everything before
it is sent.
