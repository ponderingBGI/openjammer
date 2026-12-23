# What `oj-video` is built with

## Syphon, from source

`Syphon/` holds the part of the [Syphon Framework](https://github.com/Syphon/Syphon-Framework) that finds the pictures of other programs and hands frames over, which is all `oj-video` uses: no OpenGL, no Metal, no shaders. The files are copied without a change from `vendor/Syphon` in the source archive of [syphon-python 0.2.0](https://pypi.org/project/syphon-python/0.2.0/) (sha256 `14801b7213266a5c3b8ca2c3c4e95f3e837bcc43d65818d1b39a937fd9b672a0`), and are built into `oj-video` on macOS by its `build.rs`.

Copyright 2010 bangnoise (Tom Butterworth) and vade (Anton Marini), under the BSD licence in [`Syphon/License.txt`](Syphon/License.txt).

## Spout

On Windows the crate [`spout2-rs`](https://crates.io/crates/spout2-rs) brings Spout's sources itself. `Spout-LICENSE.txt` is the licence in it, kept here because the installers carry it (`scripts/core-bundle-licenses.ts`).
