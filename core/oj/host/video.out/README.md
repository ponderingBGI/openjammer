# video.out

Sends a picture to other programs, live. The host provides this kind; it has no `kind.rs`.

- **On Linux** it is a camera called `name` in every program that takes one: OBS (Video Capture Device (PipeWire)), a browser, a video call. macOS, Windows and a page: not yet; the node says so.
- **`seen`** is 1 while a program looks. Nothing is copied while none does.
- **`said`** is why it cannot be seen, or empty.
- **The size** is the picture's own. When it changes, the camera is offered anew under the same name, so keep one size for a show.
- **Beside the engine.** Each node has a process of its own (`oj-video`). The engine hands it the newest picture and never waits: a program that is slow to take frames misses some.
- **`oj render`** sends nothing.

```
node cam video.in
node out video.out name="Stage left"
wire cam.picture -> out.picture
```
