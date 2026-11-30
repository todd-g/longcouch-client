---
title: Lag and input delay
section: playing-online
order: 2
summary: What the delay number means, where to see your connection, and how to make play smoother.
prop: discman
---

A little lag is part of playing over the internet. Here's what you're feeling and what helps.

## What the delay means

The delay is how many frames each button press waits before it happens in the game. A frame is 1/60 of a second, so a delay of 2 is about 33 milliseconds.

Every player's presses wait the same number of frames, so the game stays fair. Long Couch picks the number when the match starts, from the connection between you. The slowest connection in the room sets it for everyone. It stays the same for the whole match, so your timing doesn't shift halfway through.

Rollback covers most of the trip between you, so the delay stays small. It's never lower than 1. Players far apart get a higher one.

## Check your connection

1. During a game, click :icon[more]: (three dots) at the bottom right of the screen.
2. Under **Help** in the menu that opens, click **Connection info** so its switch turns blue.
3. A small box of white text appears in the top left corner of the game. Its :icon[help]: opens this guide.

The box's second line starts with something like `FPS: 60 | Ping: 40ms | Delay: 2f`:

- **FPS**: how smoothly the game is running on your computer. Higher is smoother.
- **Ping**: the round trip to the other players, in milliseconds. Lower is better.
- **Delay**: this match's delay. `2f` means 2 frames.

The line under it shows each player's ping, like `P2: 40ms`. To hide the box, click :icon[more]: and turn **Connection info** off.

## Why characters jump

When a friend's press arrives later than your game guessed, your game rewinds and replays with the right input. Small corrections are invisible. Bigger ones, on a busy or unsteady connection, show up as a character snapping to a new spot. See [How online play works](/guides/how-it-works#rollback).

## Make it smoother

- Plug your computer into your router with a network cable if you can. Wi-Fi is fine, but a cable is steadier.
- Pause big downloads, uploads and video streams on your network while you play.
- Keep the game tab in front. Browsers slow down tabs you're not looking at, and everyone else waits for you.
- Close other heavy tabs and apps if your **FPS** drops.
- Play with friends nearby. Distance adds ping, and ping sets the delay.

## When it stops

If a box near the top of the game says **Waiting on** and a friend's name, their presses have stopped arriving. The game pauses so you stay in sync, and carries on by itself when they catch up.

If a bar across the very top of the screen says **Reconnecting to server…**, your own connection dropped. During a match, your spot is held for 30 seconds while you get back in.
