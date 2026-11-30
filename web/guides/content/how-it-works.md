---
title: How online play works
section: playing-online
order: 1
summary: Everyone runs the game on their own computer, and only your button presses travel between you.
prop: guide
---

Every player runs the game on their own computer, from their own copy. What travels between you is your button presses, not video. (The host can stream the game instead, for friends without it: see [Friends without the game](/guides/stream).) That's why every copy has to match: each computer plays the same game from the same presses.

Your computers talk to each other directly when they can. The Long Couch server just gets you into the room together.

## Rollback

Your friends' presses take a moment to reach you. Rather than wait for them, your game guesses that each friend is still doing what they were doing a moment ago, and keeps going.

When their real press arrives and the guess was wrong, your game quietly rewinds a few frames and plays them again with the right input. Most of the time you won't notice. On a shaky connection you might see a character jump a little as the game corrects itself.

Your own presses don't wait for your friends' to arrive, only for the small delay below. That's why rollback feels close to playing on the couch.

## A small delay

Each match starts with a small delay, counted in frames (a frame is 1/60 of a second). Long Couch picks it from your connection when the match starts, and keeps it for the whole match. See [Lag and input delay](/guides/lag).

## When the game waits

Sometimes the game pauses to stay together instead of guessing. If someone's presses stop arriving, a box near the top of the game says **Waiting on** and their name, with "The match is paused to stay in sync." It carries on by itself when they catch up.

## Out of sync

"Out of sync" means your screens no longer agree: a hit lands on one screen and misses on another. Since everyone runs their own game, nothing on screen tells you directly. You'll just notice you're not seeing the same match.

When someone reconnects or joins late, Long Couch copies the host's game to them, so everyone carries on from the same moment. If screens drift apart mid-match anyway, Long Couch keeps a record of that match so the cause can be found and fixed.

If your match has clearly gone wrong, the host can click :icon[more]: (three dots) at the bottom right of the game screen, then **End game for everyone**, the red item at the bottom of the menu. Everyone goes back to the room, and the host clicks [[Start game]] for a fresh match.

## Watchers

People watching don't run the game. They see a video of the host's screen. See [Watching and joining late](/guides/watching).
