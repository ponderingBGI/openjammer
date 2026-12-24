# light.out

Sends a picture to lamps over the network, live: each pixel across is a lamp. The host provides this kind; it has no `kind.rs`.

- **`picture`** may come from anywhere: `light.show` makes one with a pixel for each lamp, and a video or a visual lights the stage with its colours, each lamp with the part of it above that lamp. With `lamps` at 0 there are as many as the picture is wide, or 8 when it is wider than 170.
- **`makes`** is what a lamp listens to, in the order of its channels. A lamp with a white channel gets the white its colours have in common there. One with a dimmer gets `level` there and its full colours beside it.
- **`first`** is the address the first lamp is set to (1 to 512), as its display says. The next one stands right behind it, or `apart` channels on: a lamp with 7 channels of which the first 4 are `dimmer_rgb` has `makes=2 apart=7`, and the other three get 0. For lamps at other addresses use one more `light.out`; several may share a `universe`.
- **`over`** is sACN (E1.31) or Art-Net. Nodes, light desks, light programs and LED controllers such as WLED understand one or both.
- **`to`** is the address of the node, such as `192.168.1.50`. Empty, it goes to everybody on every network this computer is on, which needs nothing set up with a cable. Over wireless, give the address.
- Universe 1 is the first in both. Art-Net itself calls that one 0.
- **`said`** is why nothing gets out, or empty. Lamps do not answer, so that one is dark is not known here.
- **Lamps keep their look** when a kind before this one fails, and from one song of a set to the next. After this node is gone they keep it for 5 seconds and then go dark, unless another one lights the same universe.
- Two of these on the same channels: the one that came later wins. A light desk that sends the same universe over sACN with a priority above 100 takes over.
- **`level` at 0** is dark on the whole stage.
- **`oj render`** and the version in a browser send nothing.

```
node show light.show lamps=4
node out  light.out  first=1
wire show.picture -> out.picture
```
