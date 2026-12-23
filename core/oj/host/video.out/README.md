# video.out

Sends a picture to other programs, live. The host provides this kind; it has no `kind.rs`.

- **On Linux** it is a camera called `name` in every program that takes one: OBS (Video Capture Device (PipeWire)), a browser, a video call. A page: not yet; the node says so.
- **On macOS** it is a Syphon source, `Openjammer` with this `name`, and **on Windows** a Spout sender called `Openjammer: <name>`: Resolume, TouchDesigner and OBS list it among their Syphon or Spout sources.
- **`seen`** is 1 while a program looks. Spout does not tell, so on Windows it is 1 while the picture is sent.
- **`said`** is why it cannot be seen, or empty.
- **The size** is the picture's own. When it changes, the source may be offered anew under the same name, so keep one size for a show.
- **Beside the engine.** Each node has a process of its own (`oj-video`). The engine hands it the newest picture and never waits: a program that is slow to take frames misses some.
- **`oj render`** sends nothing.

```
node cam video.in
node out video.out name="Stage left"
wire cam.picture -> out.picture
```
