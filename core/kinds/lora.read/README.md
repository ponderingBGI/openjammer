# lora.read

```
node weights lora.read
node show    ctl.print
wire weights.said -> show.text
```

Read a LoRA from a safetensors file and see what it was trained for before
using it. Save the patch above as `song.oj`, then run
`oj blob add song.oj x.safetensors weights.file` to keep the file beside it.
For the same check without a patch, run

```sh
oj make lora.read file=@x.safetensors --out d
```

| Port | Type | What it holds |
|---|---|---|
| `file` in | `bytes` | The file, from a `blob:` constant or a wire. |
| `lora` out | `model.lora` | The original file, byte for byte, or nothing if the check failed. Wire this to another `model.lora` port. |
| `base` out | `text` | A short name for the base, or `unknown`. |
| `trigger` out | `text` | The word or phrase to put in the prompt, empty if unstated. |
| `rank` out | `number` | The smaller of the two matrix dimensions of the down (A) weight, ignoring the kernel of a convolution. The largest rank if layers differ. |
| `licence` out | `text` | The licence as written in the header, empty if unstated. Check the base model's terms too. A file's licence can describe the adapter alone. |
| `said` out | `text` | The base, rank, layer count, file size in MB, trigger, licence and anything unusual, or one line saying what went wrong. |

This sandbox job works locally. It checks the header and where every tensor
lies, without loading a model or reading the numbers in the weights. A
missing input, a broken header, a tensor of the wrong size, a gap or
overlap, extra data or a file without LoRA weights leaves `lora` empty.
Read `said` for the reason. A stored file that has yet to arrive holds
the job until it comes.

The whole file may be at most 700 MiB (734,003,200 bytes), the header
at most 100 MB (100,000,000 bytes). The job has 2 GiB for the input, the
output and the header check. A link can send up to 256 MiB. For a larger
file put a copy beside each patch that needs it. A served patch counts
both the file and the output towards its 512 MiB of result history. When
they do not fit, the ports still give the result.

A LoRA of a real person is personal data. Keep it beside the patch, out
of the shared blob folder, unless you mean to share it. A job's result
can also be kept on disk. Set `OJ_STORE` to an empty string to turn off
the shared result cache.

## What the header tells us

A layer needs a matching pair of weights, `lora_A` and `lora_B`,
`lora_down` and `lora_up`, or `lora.down` and `lora.up`. LyCORIS
`hada_w1` and `hada_w2` pairs and `lokr_w1` and `lokr_w2` also count.
Their split factors give a rank from the `_b` weights. When all the
LoKr weights are whole there is no down weight to measure. Then `rank`
is zero and `said` tells you why. The check cannot tell whether a
particular loader can use the weights.

The reader looks in `__metadata__` for ModelSpec's
`modelspec.architecture`, `modelspec.trigger_phrase` and
`modelspec.license` first. A `modelspec.title` goes in `said` only.
For the base it then tries `ss_base_model_version`, `ss_sd_model_name`
and `ss_base_model`, then `base_model`, `base_model_name_or_path` and
`arch`. A diffusers `lora_adapter_metadata` can also name the base.

These are the names it knows. It takes the last part of a path, setting
aside a final `/lora` or `.safetensors`. Case does not matter, and
dots, underscores and dashes read alike. A name must match in full.

| Name in the header | `base` |
|---|---|
| `flux-1-dev`, `flux1-dev` | `flux-1-dev` |
| `flux-1-schnell`, `flux1-schnell` | `flux-1-schnell` |
| `flux-2-dev`, `flux2-dev` | `flux-2-dev` |
| `flux-2-klein-4b`, `flux2-klein-4b`, with or without `base-` before `4b` | `flux-2-klein-4b` |
| The same names with `9b` | `flux-2-klein-9b` |
| `qwen-image`, `qwen-image-edit` | `qwen-image`, `qwen-image-edit` respectively |
| `stable-diffusion-xl-v1-base`, `stable-diffusion-xl-base-1.0`, `sd_xl_base_1.0`, `sdxl_base_v1-0`, `sdxl_1.0`, `sdxl` | `sdxl` |
| `stable-diffusion-v1`, `sd-v1` | `sd-1` |
| `stable-diffusion-v1-5`, `sd_1.5`, `v1-5-pruned-emaonly` | `sd-1.5` |
| `stable-diffusion-v2-512`, `stable-diffusion-v2-768-v` | `sd-2-512`, `sd-2-768-v` respectively |
| `sd_2.1`, `stable-diffusion-2-1` | `sd-2.1` |

Anything else gives `unknown`. For instance, `flux.1` alone does not
say whether the base was dev or schnell.

Some files add `ss_trigger_word`, `ss_trigger_phrase` or `trigger_word`,
or a licence under `ss_base_model_license`, `ss_license`,
`base_model_license` or `license`. AI Toolkit also writes a trigger as
one entry in `ss_tag_frequency`, such as `{"1_pearl":{"pearl":1}}`.
Ordinary counts of words in captions tell us no trigger.
