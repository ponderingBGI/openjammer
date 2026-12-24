# Sounds that ship with Openjammer

The bytes an instrument in `core/kinds` plays. An instrument is a kind made of a patch, and its `patch.oj` names its sound by the SHA-256 of the bytes: `sound=blob:<hash>:grand-piano.ojs`. The file lies here under that hash, 64 small hex digits and nothing else.

`SOURCES.md` lists every file with the sound it is, where it came from and its licence. A file goes in only with a line there, and only under a licence that lets us give it away.

A file no shipped kind names, one a kind names that is not here, and one whose bytes are not its name each fail the builds (`scripts/shipped-sounds.ts`). How each part of Openjammer finds these files is in [Stored bytes](../README.md#stored-bytes-blob-constants).
