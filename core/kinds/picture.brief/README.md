# picture.brief

Keep a picture request on the canvas without running a generator. The words
of the prompt, the proportions and the proposed generator name pass through
as text. This works in a browser without a worker, credentials or job.

```
node brief picture.brief prompt="A trail above a lake" shape="4:5" provider="picture.codex"
node camera picture.codex
wire brief.words -> camera.prompt
wire brief.ratio -> camera.shape
```

The generator name is a suggestion. To use it in a patch, choose the kind
of the camera yourself. A connected worker has its own permissions.
