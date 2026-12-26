# Building the sounds

`all.sh <folder>` makes every file in `core/sounds` from recordings, and the kinds that play them. It takes about a minute. Nothing here runs when Openjammer is built or played: the files it makes are in the repository.

- `pack.py` cuts, loops, measures and writes the file format, which [`audio.multisample`](../../kinds/audio.multisample/README.md) describes. `../encode` makes the recordings small.
- `piano.py`, `drums.py`, `brushes.py` and `instruments.py` say which recordings make which instrument, and `tuned.py` evens an instrument out from key to key.
- `kinds.py` writes `core/kinds/instrument.*` and `../SOURCES.md`.

It needs Rust, and Python with `numpy`, `scipy` and `soundfile`. The folder holds the recordings unpacked:

| In the folder | What | Licence |
|---|---|---|
| `src/sal/SalamanderGrandPianoV3_44.1khz16bit` | [Salamander Grand Piano V3](https://freepats.zenvoid.org/Piano/acoustic-grand-piano.html), 44.1 kHz | CC BY 3.0 |
| `src/virt` | [Virtuosity Drums](https://versilian-studios.com/virtuosity-drums/) | CC0 |
| `src/vsco/*.xrni` | [VSCO 2 Community Edition](https://versilian-studios.com/vsco-community/), for Renoise | CC0 |
| `src/vcsl/VCSL-1.2.2-RC` | [Versilian Community Sample Library](https://github.com/sgossner/VCSL) | CC0 |
| `src/nylon`, `src/harp` | [Spanish classical guitar](https://freepats.zenvoid.org/Guitar/acoustic-guitar.html) and [concert harp](https://freepats.zenvoid.org/OrchestralStrings/harp.html), FreePats | CC0 |
| `../sfzinstruments/karoryfer.*` | Growlybass, Meatbass, Emilyguitar, Shinyguitar and Swirly Drums, and `karoryfer-bigcat.cello`, from [sfzinstruments](https://github.com/sfzinstruments) | CC0 |
| `../sfzinstruments/gregsullivan.e-pianos` | [Greg Sullivan's electric pianos](https://github.com/sfzinstruments/gregsullivan.e-pianos) | CC BY 3.0 |

A recording goes in only when its licence lets anyone pass it on, also inside something sold: CC0, or CC BY with its credit. `NC` (not for sale) and "free to use in your music" do not.
