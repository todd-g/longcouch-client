# Room sounds

The sounds the room plays before a game, and the photobooth's shutter (`web/src/sounds.ts`). They are
our own: none is a recording from another product.

| File                | Plays when                     | Made from                                                                                          |
| ------------------- | ------------------------------ | -------------------------------------------------------------------------------------------------- |
| `door-open.mp3`     | someone arrives                | ElevenLabs Sound Effects v2, "a wooden interior door creaking open"                                |
| `door-shut.mp3`     | someone leaves                 | ElevenLabs Sound Effects v2, "a wooden interior door closing"                                      |
| `camera-on.mp3`     | a camera turns on              | a 1.9 kHz beep made in ffmpeg, then two clicks from an ElevenLabs take                             |
| `controller-in.mp3` | this browser sees a controller | ElevenLabs Sound Effects v2, "plugging a wired game controller in"                                 |
| `game-start.mp3`    | the host starts the game       | ElevenLabs Sound Effects v2, "a cartridge pushed into a console", plus a short hiss made in ffmpeg |
| `shutter.mp3`       | the winner's photobooth snaps  | ElevenLabs Sound Effects v2, "a 1990s point-and-shoot film camera shutter click followed by a short motor film advance whir" |

The ElevenLabs takes were generated on the owner's account (flow "Lobby
sounds"), which keeps the full-length originals.

Each file is the take cut to length, band-limited (70 Hz to 9 kHz), mono,
22.05 kHz, 64 kbps MP3. The narrow band is what makes them sound like 1999.
Peaks are set per file so they sit level with each other: the door creak at
-8 dB, the door shut at -6 dB, the camera and the shutter at -8 dB, the other two at -3 dB.
`sounds.ts` turns them all down again.
