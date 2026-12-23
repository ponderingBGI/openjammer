# video.in

Live video: a webcam, or the picture another program sends (OBS, Resolume, TouchDesigner). It is a `picture` that changes, so it goes wherever a picture goes. The host provides this kind; it has no `kind.rs`.

- **`from`** is the source by its name, as `oj devices` lists it after `video`. Empty takes the first camera, or on macOS and Windows the first program that sends. The name goes with the patch; on a computer without that source the node waits for it and says so.
- **`live`** at 0 holds the frame it has, at once, and at 1 goes on. A still frame is also what a generator needs: it makes a picture from one frame, not from every one.
- **`side`** is the longest side of the frames, in pixels. The camera is asked for its smallest size that is large enough and smooth, and the frames are made smaller beside the engine.
- **`said`** is what comes in (`Integrated Camera 1280x720`), or why nothing does.
- **When the source goes away** the last frame stays, and the node takes the source again when it is back. It never takes another camera in its place.
- **Beside the engine.** Each node has a process of its own (`oj-video`) that speaks to the camera, so a driver that hangs or crashes stops one picture and no sound. The engine takes the newest frame 60 times a second at most and never waits for one.
- **What each system has.** Linux: every camera and video source of PipeWire. macOS: every camera, which macOS asks about first, and every program that sends with Syphon. Windows: every camera, and every program that sends with Spout. A page: the cameras the browser lets it see, which it asks the person about first.
- **`oj render`** has no camera: the node gives no picture there.

```
node cam    video.in
node screen picture.out
wire cam.picture -> screen.picture
```
