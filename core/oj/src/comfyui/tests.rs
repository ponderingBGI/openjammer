use super::*;
use serde_json::json;

const TXT2IMG: &str = include_str!("../../../kinds/picture.comfyui/workflows/txt2img.json");
const IMG2IMG: &str = include_str!("../../../kinds/picture.comfyui/workflows/img2img.json");

fn names(list: &[&str]) -> BTreeSet<String> {
    list.iter().map(|n| n.to_string()).collect()
}

fn converted(graph: &Value) -> Converted {
    convert(graph.to_string().as_bytes()).unwrap_or_else(|e| panic!("refused: {e}"))
}

fn refused(bytes: &[u8]) -> String {
    match convert(bytes) {
        Ok(c) => panic!("taken, bound {:?}", c.bound),
        Err(e) => e,
    }
}

fn value(c: &Converted) -> Value {
    serde_json::from_slice(&c.text).expect("written as JSON")
}

/// The shipped workflow with each `$name` put back as a value a person's
/// own export would hold.
fn exported(text: &str) -> Value {
    let mut graph: Value = serde_json::from_str(text).unwrap();
    fn undo(v: &mut Value) {
        match v {
            Value::Object(m) => m.values_mut().for_each(undo),
            Value::Array(a) => a.iter_mut().for_each(undo),
            Value::String(s) => {
                *v = match s.as_str() {
                    "$checkpoint" => json!("v1-5-pruned-emaonly.safetensors"),
                    "$prompt" => json!("a cat on a sofa"),
                    "$negative" => json!("blurry"),
                    "$seed" => json!(156680208700286u64),
                    "$steps" => json!(20),
                    "$cfg" => json!(8.0),
                    "$width" | "$height" => json!(512),
                    "$strength" => json!(0.87),
                    "$image" => json!("example.png"),
                    _ => return,
                }
            }
            _ => {}
        }
    }
    undo(&mut graph);
    graph
}

#[test]
fn the_shipped_workflows_exported_bind_back_to_their_places() {
    for (shipped, bound) in [
        (
            TXT2IMG,
            names(&[
                "prompt", "negative", "seed", "steps", "cfg", "width", "height",
            ]),
        ),
        (
            IMG2IMG,
            names(&[
                "prompt", "negative", "seed", "steps", "cfg", "strength", "image",
            ]),
        ),
    ] {
        let c = converted(&exported(shipped));
        assert_eq!(c.bound, bound);
        // The same file but for the model, which is kept as the person
        // built it for.
        let mut want: Value = serde_json::from_str(shipped).unwrap();
        want["4"]["inputs"]["ckpt_name"] = json!("v1-5-pruned-emaonly.safetensors");
        assert_eq!(value(&c), want);
        assert!(
            c.notes
                .iter()
                .any(|n| n.contains("model is kept") && n.contains("v1-5")),
            "{:?}",
            c.notes
        );
    }
}

#[test]
fn a_workflow_written_out_reads_one_node_a_line_by_number() {
    let c = converted(&exported(TXT2IMG));
    let text = String::from_utf8(c.text).unwrap();
    let ids: Vec<&str> = text
        .lines()
        .skip(1)
        .filter_map(|l| l.split('"').nth(1))
        .collect();
    assert_eq!(ids, ["3", "4", "5", "6", "7", "8", "9"]);
    assert!(text.ends_with("}\n"));
}

#[test]
fn a_workflow_with_its_own_places_is_kept_as_written() {
    let c = convert(TXT2IMG.as_bytes()).unwrap();
    assert_eq!(c.text, TXT2IMG.as_bytes());
    assert_eq!(
        c.bound,
        names(&[
            "checkpoint",
            "prompt",
            "negative",
            "seed",
            "steps",
            "cfg",
            "width",
            "height"
        ])
    );
    let typo = TXT2IMG.replace("$seed", "$sed");
    assert!(refused(typo.as_bytes()).contains("'$sed'"));
    // A text that is not a dollar and a name alone is no place.
    let note = TXT2IMG.replace("\"openjammer\"", "\"$5 note\"");
    assert_eq!(convert(note.as_bytes()).unwrap().text, note.as_bytes());
}

fn sdxl() -> Value {
    json!({
        "4": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": "sd_xl_base_1.0.safetensors"}},
        "12": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": "sd_xl_refiner_1.0.safetensors"}},
        "5": {"class_type": "EmptyLatentImage", "inputs": {"width": 1024, "height": 1024, "batch_size": 1}},
        "6": {"class_type": "CLIPTextEncodeSDXL", "inputs": {"text_g": "a fox", "text_l": "a fox", "width": 4096, "height": 4096,
              "crop_w": 0, "crop_h": 0, "target_width": 4096, "target_height": 4096, "clip": ["4", 1]}},
        "7": {"class_type": "CLIPTextEncodeSDXL", "inputs": {"text_g": "ugly", "text_l": "ugly", "width": 4096, "height": 4096,
              "crop_w": 0, "crop_h": 0, "target_width": 4096, "target_height": 4096, "clip": ["4", 1]}},
        "15": {"class_type": "CLIPTextEncode", "inputs": {"text": "a fox", "clip": ["12", 1]}},
        "16": {"class_type": "CLIPTextEncode", "inputs": {"text": "ugly", "clip": ["12", 1]}},
        "10": {"class_type": "KSamplerAdvanced", "inputs": {"add_noise": "enable", "noise_seed": 721897303308196u64, "steps": 25, "cfg": 8,
              "sampler_name": "euler", "scheduler": "normal", "start_at_step": 0, "end_at_step": 10000,
              "return_with_leftover_noise": "enable", "model": ["4", 0], "positive": ["6", 0], "negative": ["7", 0], "latent_image": ["5", 0]}},
        "11": {"class_type": "KSamplerAdvanced", "inputs": {"add_noise": "disable", "noise_seed": 0, "steps": 25, "cfg": 8,
              "sampler_name": "euler", "scheduler": "normal", "start_at_step": 20, "end_at_step": 10000,
              "return_with_leftover_noise": "disable", "model": ["12", 0], "positive": ["15", 0], "negative": ["16", 0], "latent_image": ["10", 0]}},
        "17": {"class_type": "VAEDecode", "inputs": {"samples": ["11", 0], "vae": ["12", 2]}},
        "19": {"class_type": "SaveImage", "inputs": {"filename_prefix": "ComfyUI", "images": ["17", 0]}}
    })
}

#[test]
fn an_sdxl_workflow_binds_both_texts_of_each_encoder_and_leaves_the_refiner() {
    let c = converted(&sdxl());
    let g = value(&c);
    assert_eq!(
        c.bound,
        names(&["prompt", "negative", "seed", "steps", "cfg", "width", "height"])
    );
    for (node, text) in [("6", "$prompt"), ("7", "$negative")] {
        assert_eq!(g[node]["inputs"]["text_g"], json!(text));
        assert_eq!(g[node]["inputs"]["text_l"], json!(text));
        // The conditioning's own size is not the picture's.
        assert_eq!(g[node]["inputs"]["width"], json!(4096));
    }
    // The refiner's texts are the prompt too; its seed, steps and cfg are its own.
    assert_eq!(g["15"]["inputs"]["text"], json!("$prompt"));
    assert_eq!(g["16"]["inputs"]["text"], json!("$negative"));
    assert_eq!(g["10"]["inputs"]["noise_seed"], json!("$seed"));
    assert_eq!(g["10"]["inputs"]["steps"], json!("$steps"));
    assert_eq!(g["11"]["inputs"]["noise_seed"], json!(0));
    assert_eq!(g["11"]["inputs"]["steps"], json!(25));
    assert_eq!(g["11"]["inputs"]["cfg"], json!(8));
    assert_eq!(g["5"]["inputs"]["width"], json!("$width"));
    assert!(
        c.notes
            .iter()
            .any(|n| n.contains("node 11") && n.contains("another sampler")),
        "{:?}",
        c.notes
    );
}

#[test]
fn a_base_that_stops_early_keeps_its_steps() {
    let mut g = sdxl();
    g["10"]["inputs"]["end_at_step"] = json!(20);
    let c = converted(&g);
    assert!(!c.bound.contains("steps"));
    assert!(
        c.notes.iter().any(|n| n.contains("steps are kept")),
        "{:?}",
        c.notes
    );
}

fn flux_custom() -> Value {
    json!({
        "6": {"class_type": "CLIPTextEncode", "inputs": {"text": "a red bicycle", "clip": ["11", 0]}},
        "8": {"class_type": "VAEDecode", "inputs": {"samples": ["13", 0], "vae": ["10", 0]}},
        "9": {"class_type": "SaveImage", "inputs": {"filename_prefix": "ComfyUI", "images": ["8", 0]}},
        "10": {"class_type": "VAELoader", "inputs": {"vae_name": "ae.safetensors"}},
        "11": {"class_type": "DualCLIPLoader", "inputs": {"clip_name1": "t5xxl_fp16.safetensors", "clip_name2": "clip_l.safetensors", "type": "flux"}},
        "12": {"class_type": "UNETLoader", "inputs": {"unet_name": "flux1-dev.safetensors", "weight_dtype": "default"}},
        "13": {"class_type": "SamplerCustomAdvanced", "inputs": {"noise": ["25", 0], "guider": ["22", 0], "sampler": ["16", 0], "sigmas": ["17", 0], "latent_image": ["27", 0]}},
        "16": {"class_type": "KSamplerSelect", "inputs": {"sampler_name": "euler"}},
        "17": {"class_type": "BasicScheduler", "inputs": {"scheduler": "simple", "steps": 20, "denoise": 1, "model": ["12", 0]}},
        "22": {"class_type": "BasicGuider", "inputs": {"model": ["12", 0], "conditioning": ["26", 0]}},
        "25": {"class_type": "RandomNoise", "inputs": {"noise_seed": 219670278747233u64}},
        "26": {"class_type": "FluxGuidance", "inputs": {"guidance": 3.5, "conditioning": ["6", 0]}},
        "27": {"class_type": "EmptySD3LatentImage", "inputs": {"width": 1024, "height": 1024, "batch_size": 1}}
    })
}

#[test]
fn a_flux_workflow_with_a_custom_sampler_binds_through_its_guider_noise_and_sigmas() {
    let c = converted(&flux_custom());
    let g = value(&c);
    assert_eq!(
        c.bound,
        names(&["prompt", "seed", "steps", "width", "height"])
    );
    assert_eq!(g["6"]["inputs"]["text"], json!("$prompt"));
    assert_eq!(g["25"]["inputs"]["noise_seed"], json!("$seed"));
    assert_eq!(g["17"]["inputs"]["steps"], json!("$steps"));
    // Not a picture in: the denoise is the workflow's.
    assert_eq!(g["17"]["inputs"]["denoise"], json!(1));
    assert_eq!(g["26"]["inputs"]["guidance"], json!(3.5));
    assert_eq!(g["27"]["inputs"]["height"], json!("$height"));
    assert!(
        c.notes.iter().any(|n| n.contains("flux1-dev")),
        "{:?}",
        c.notes
    );
}

#[test]
fn a_flux_workflow_on_a_ksampler_keeps_its_cfg_and_says_the_negative_is_zeroed() {
    let g = json!({
        "4": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": "flux1-dev-fp8.safetensors"}},
        "5": {"class_type": "EmptyLatentImage", "inputs": {"width": 1024, "height": 1024, "batch_size": 1}},
        "6": {"class_type": "CLIPTextEncodeFlux", "inputs": {"clip_l": "a lighthouse", "t5xxl": "a lighthouse at dusk", "guidance": 3.5, "clip": ["4", 1]}},
        "30": {"class_type": "ConditioningZeroOut", "inputs": {"conditioning": ["6", 0]}},
        "3": {"class_type": "KSampler", "inputs": {"seed": 1, "steps": 20, "cfg": 1, "sampler_name": "euler", "scheduler": "simple", "denoise": 1,
              "model": ["4", 0], "positive": ["6", 0], "negative": ["30", 0], "latent_image": ["5", 0]}},
        "8": {"class_type": "VAEDecode", "inputs": {"samples": ["3", 0], "vae": ["4", 2]}},
        "9": {"class_type": "SaveImage", "inputs": {"filename_prefix": "x", "images": ["8", 0]}}
    });
    let c = converted(&g);
    let out = value(&c);
    assert_eq!(
        c.bound,
        names(&["prompt", "seed", "steps", "width", "height"])
    );
    assert_eq!(out["6"]["inputs"]["clip_l"], json!("$prompt"));
    assert_eq!(out["6"]["inputs"]["t5xxl"], json!("$prompt"));
    assert_eq!(out["3"]["inputs"]["cfg"], json!(1));
    assert!(c.notes.iter().any(|n| n.contains("Flux")), "{:?}", c.notes);
    assert!(
        c.notes.iter().any(|n| n.contains("zeroed")),
        "{:?}",
        c.notes
    );
}

#[test]
fn a_picture_to_picture_workflow_binds_strength_and_its_pictures_by_node_number() {
    let g = json!({
        "4": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": "m.safetensors"}},
        "20": {"class_type": "LoadImage", "inputs": {"image": "style.png"}},
        "10": {"class_type": "LoadImage", "inputs": {"image": "photo.png"}},
        "13": {"class_type": "ImageScale", "inputs": {"upscale_method": "lanczos", "width": 768, "height": 768, "crop": "center", "image": ["10", 0]}},
        "11": {"class_type": "VAEEncode", "inputs": {"pixels": ["13", 0], "vae": ["4", 2]}},
        "6": {"class_type": "CLIPTextEncode", "inputs": {"text": "as a watercolour", "clip": ["4", 1]}},
        "7": {"class_type": "CLIPTextEncode", "inputs": {"text": "", "clip": ["4", 1]}},
        "3": {"class_type": "KSampler", "inputs": {"seed": 5, "steps": 30, "cfg": 6.5, "sampler_name": "euler", "scheduler": "normal", "denoise": 0.55,
              "model": ["4", 0], "positive": ["6", 0], "negative": ["7", 0], "latent_image": ["11", 0]}},
        "8": {"class_type": "VAEDecode", "inputs": {"samples": ["3", 0], "vae": ["4", 2]}},
        "9": {"class_type": "PreviewImage", "inputs": {"images": ["8", 0]}}
    });
    let c = converted(&g);
    let out = value(&c);
    assert_eq!(
        c.bound,
        names(&["prompt", "negative", "seed", "steps", "cfg", "strength", "image", "image2"])
    );
    assert_eq!(out["3"]["inputs"]["denoise"], json!("$strength"));
    assert_eq!(out["10"]["inputs"]["image"], json!("$image"));
    assert_eq!(out["20"]["inputs"]["image"], json!("$image2"));
    // The scale is the workflow's: no empty latent gives the size.
    assert_eq!(out["13"]["inputs"]["width"], json!(768));
}

#[test]
fn conditioning_is_followed_through_the_nodes_that_pass_it_on() {
    let g = json!({
        "4": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": "m"}},
        "5": {"class_type": "EmptyLatentImage", "inputs": {"width": 512, "height": 512, "batch_size": 1}},
        "6": {"class_type": "CLIPTextEncode", "inputs": {"text": "sky", "clip": ["4", 1]}},
        "16": {"class_type": "CLIPTextEncode", "inputs": {"text": "sea", "clip": ["4", 1]}},
        "17": {"class_type": "ConditioningCombine", "inputs": {"conditioning_1": ["6", 0], "conditioning_2": ["16", 0]}},
        "7": {"class_type": "CLIPTextEncode", "inputs": {"text": "dull", "clip": ["4", 1]}},
        "40": {"class_type": "PrimitiveString", "inputs": {"value": "a word from a node"}},
        "41": {"class_type": "CLIPTextEncode", "inputs": {"text": ["40", 0], "clip": ["4", 1]}},
        "42": {"class_type": "ConditioningConcat", "inputs": {"conditioning_to": ["17", 0], "conditioning_from": ["41", 0]}},
        "18": {"class_type": "ControlNetApplyAdvanced", "inputs": {"positive": ["42", 0], "negative": ["7", 0], "control_net": ["19", 0], "image": ["20", 0], "strength": 1}},
        "19": {"class_type": "ControlNetLoader", "inputs": {"control_net_name": "canny.safetensors"}},
        "20": {"class_type": "LoadImage", "inputs": {"image": "edges.png"}},
        "3": {"class_type": "KSampler", "inputs": {"seed": 5, "steps": 30, "cfg": 6.5, "sampler_name": "euler", "scheduler": "normal", "denoise": 1,
              "model": ["4", 0], "positive": ["18", 0], "negative": ["18", 1], "latent_image": ["5", 0]}},
        "8": {"class_type": "VAEDecode", "inputs": {"samples": ["3", 0], "vae": ["4", 2]}},
        "9": {"class_type": "SaveImage", "inputs": {"images": ["8", 0], "filename_prefix": "x"}}
    });
    let c = converted(&g);
    let out = value(&c);
    for node in ["6", "16"] {
        assert_eq!(out[node]["inputs"]["text"], json!("$prompt"), "node {node}");
    }
    assert_eq!(out["40"]["inputs"]["value"], json!("$prompt"));
    assert_eq!(out["7"]["inputs"]["text"], json!("$negative"));
    // The control net's picture is a picture in; the latent is empty, so
    // no strength.
    assert_eq!(out["20"]["inputs"]["image"], json!("$image"));
    assert!(!c.bound.contains("strength"));
}

#[test]
fn a_text_both_reach_is_the_prompt_and_said_so() {
    let mut g = exported(TXT2IMG);
    g["3"]["inputs"]["negative"] = json!(["6", 0]);
    let c = converted(&g);
    assert!(c.bound.contains("prompt") && !c.bound.contains("negative"));
    assert!(
        c.notes.iter().any(|n| n.contains("same text")),
        "{:?}",
        c.notes
    );
}

#[test]
fn a_file_saved_the_ordinary_way_is_refused_with_where_to_export() {
    let ui = json!({"last_node_id": 9, "last_link_id": 9, "nodes": [{"id": 3, "type": "KSampler"}], "links": [[1, 4, 0, 3, 0, "MODEL"]], "version": 0.4});
    let said = refused(ui.to_string().as_bytes());
    assert_eq!(
        said,
        "this workflow is saved the ordinary way: use Export (API) in ComfyUI's workflow menu"
    );
}

#[test]
fn what_is_not_a_workflow_is_refused_in_one_line() {
    let lines = [
        refused(b"not json at all"),
        refused(b"\xff\xfe{}"),
        refused(b"[1, 2]"),
        refused(b"{}"),
        refused(br#"{"3": {"class_type": 7, "inputs": {}}}"#),
        refused(br#"{"3": {"class_type": "KSampler", "inputs": [1]}}"#),
        refused(br#"{"3": "KSampler"}"#),
        refused(&vec![b' '; MOST_BYTES + 1]),
    ];
    for line in &lines {
        assert!(!line.contains('\n') && line.len() < 120, "{line}");
    }
    assert!(lines[7].contains("too large"));
    // No picture kept, no sampler.
    let mut g = exported(TXT2IMG);
    g.as_object_mut().unwrap().remove("9");
    assert!(refused(g.to_string().as_bytes()).contains("SaveImage"));
    let g = json!({"1": {"class_type": "SaveImage", "inputs": {"images": ["2", 0]}}, "2": {"class_type": "EmptyImage", "inputs": {"width": 8, "height": 8}}});
    assert!(refused(g.to_string().as_bytes()).contains("no sampler"));
    // A sampler fed by no text, and no picture in: the words would do nothing.
    let mut g = exported(TXT2IMG);
    g["3"]["inputs"]["positive"] = json!(["99", 0]);
    g["3"]["inputs"]["negative"] = json!(["99", 0]);
    assert!(refused(g.to_string().as_bytes()).contains("takes words"));
}

#[test]
fn hostile_files_end_cleanly() {
    // Nested far deeper than any workflow: the reader stops, it does not
    // run out of stack.
    let deep = format!("{}{}", "[".repeat(100_000), "]".repeat(100_000));
    assert!(refused(deep.as_bytes()).contains("not JSON"));
    let deep = format!(
        "{{\"3\": {{\"class_type\": \"KSampler\", \"inputs\": {{\"x\": {}{}}}}}}}",
        "[".repeat(5000),
        "]".repeat(5000)
    );
    refused(deep.as_bytes());
    // A number too large for a double is no JSON this reads; one too large
    // for a whole number is a double.
    let mut g = exported(TXT2IMG).to_string();
    assert!(refused(
        g.replace("\"batch_size\":1", "\"batch_size\":1e999")
            .as_bytes()
    )
    .contains("not JSON"));
    g = g.replace(
        "\"batch_size\":1",
        "\"batch_size\":123456789012345678901234567890",
    );
    assert!(convert(g.as_bytes()).is_ok());
    // Conditioning that goes round in a circle, and a chain longer than
    // the depth followed.
    let mut g = exported(TXT2IMG);
    g["20"] = json!({"class_type": "ConditioningCombine", "inputs": {"conditioning_1": ["21", 0], "conditioning_2": ["20", 0]}});
    g["21"] = json!({"class_type": "ConditioningCombine", "inputs": {"conditioning_1": ["20", 0], "conditioning_2": ["6", 0]}});
    g["3"]["inputs"]["positive"] = json!(["20", 0]);
    g["3"]["inputs"]["latent_image"] = json!(["22", 0]);
    g["22"] = json!({"class_type": "LatentUpscale", "inputs": {"samples": ["23", 0], "width": 1, "height": 1}});
    g["23"] = json!({"class_type": "LatentUpscale", "inputs": {"samples": ["22", 0], "width": 1, "height": 1}});
    let c = converted(&g);
    assert_eq!(value(&c)["6"]["inputs"]["text"], json!("$prompt"));
    let mut g = exported(TXT2IMG);
    let mut last = "6".to_string();
    for n in 100..200 {
        g[n.to_string()] =
            json!({"class_type": "ConditioningSetArea", "inputs": {"conditioning": [last, 0]}});
        last = n.to_string();
    }
    g["3"]["inputs"]["positive"] = json!([last, 0]);
    assert!(refused(g.to_string().as_bytes()).contains("takes words"));
    // Links to nodes that are not there, of the wrong shape, or with a
    // slot that is not a whole number.
    let mut g = exported(TXT2IMG);
    g["3"]["inputs"]["model"] = json!(["nowhere", 0]);
    g["3"]["inputs"]["latent_image"] = json!(["5", -1]);
    g["8"]["inputs"]["samples"] = json!(["3", "0", 1]);
    let c = converted(&g);
    assert!(!c.bound.contains("width"));
    // Too many nodes.
    let many: Map<String, Value> = (0..=MOST_NODES)
        .map(|n| {
            (
                n.to_string(),
                json!({"class_type": "SaveImage", "inputs": {}}),
            )
        })
        .collect();
    assert!(refused(Value::Object(many).to_string().as_bytes()).contains("more than"));
    // Ids with dots and slashes are only ids: never a path.
    let mut g = exported(TXT2IMG);
    let node = g.as_object_mut().unwrap().remove("9").unwrap();
    g["../../../etc/passwd"] = node;
    let c = converted(&g);
    assert!(value(&c).get("../../../etc/passwd").is_some());
    // An id with a line break is not an export.
    let mut g = exported(TXT2IMG);
    g["9\n"] = json!({"class_type": "SaveImage", "inputs": {}});
    refused(g.to_string().as_bytes());
}

#[test]
fn a_stem_is_a_plain_word() {
    assert_eq!(stem("My Flux (v2).json"), "my-flux-v2");
    assert_eq!(stem("../../etc/passwd"), "passwd");
    assert_eq!(stem("C:\\x\\..\\..\\evil.JSON"), "evil");
    assert_eq!(stem(".."), "workflow");
    assert_eq!(stem(""), "workflow");
    assert_eq!(stem("ünïcödé"), "n-c-d");
    assert_eq!(stem("été"), "t");
    assert_eq!(stem(&"a".repeat(200)).len(), 24);
}

struct Scratch(PathBuf);

impl Scratch {
    fn new(name: &str) -> Scratch {
        let dir = std::env::temp_dir().join(format!("oj-comfyui-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Scratch(dir)
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn shipped() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../kinds/picture.comfyui")
}

#[test]
fn adding_copies_the_kind_once_and_the_same_file_twice_is_one_workflow() {
    let scratch = Scratch::new("add");
    let kinds = scratch.0.join("kinds");
    let file = exported(TXT2IMG).to_string();
    let added = add(&kinds, &shipped(), "../My Flux.json", file.as_bytes()).unwrap();
    assert!(added.copied);
    let hash = crate::hash::hex(&crate::hash::of(file.as_bytes()));
    assert_eq!(added.name, format!("my-flux-{}", &hash[..8]));
    let copy = kinds.join(KIND);
    for shipped_file in [
        "kind.oj",
        "worker.py",
        "png.py",
        "talk.py",
        "README.md",
        "workflows/txt2img.json",
        "workflows/img2img.json",
    ] {
        assert_eq!(
            std::fs::read(copy.join(shipped_file)).unwrap(),
            std::fs::read(shipped().join(shipped_file)).unwrap(),
            "{shipped_file}"
        );
    }
    let written = copy.join(format!("workflows/{}.json", added.name));
    assert_eq!(std::fs::read(&written).unwrap(), added.converted.text);
    // Nothing else beside the patch: no scratch left.
    let beside: Vec<_> = std::fs::read_dir(&scratch.0)
        .unwrap()
        .flatten()
        .map(|e| e.file_name())
        .collect();
    assert_eq!(beside, ["kinds"]);
    let again = add(&kinds, &shipped(), "../My Flux.json", file.as_bytes()).unwrap();
    assert_eq!(again.name, added.name);
    assert!(!again.copied);
    // A file of that name changed by hand is not written over.
    std::fs::write(&written, b"{\"mine\": 1}").unwrap();
    let third = add(&kinds, &shipped(), "My Flux", file.as_bytes()).unwrap();
    assert_eq!(third.name, format!("{}-2", added.name));
    assert_eq!(std::fs::read(&written).unwrap(), b"{\"mine\": 1}");
    // The names each workflow says, for the page.
    let listed = workflows_of(&copy);
    assert_eq!(
        listed[&third.name],
        names(&["prompt", "negative", "seed", "steps", "cfg", "width", "height"])
    );
    assert!(listed["txt2img"].contains("checkpoint"));
    assert!(listed[&added.name].is_empty());
}

#[test]
fn a_copy_that_is_there_is_added_to_and_a_refused_file_writes_nothing() {
    let scratch = Scratch::new("there");
    let kinds = scratch.0.join("kinds");
    let copy = kinds.join(KIND);
    std::fs::create_dir_all(&copy).unwrap();
    std::fs::write(copy.join("kind.oj"), "mine").unwrap();
    let added = add(
        &kinds,
        &shipped(),
        "",
        exported(IMG2IMG).to_string().as_bytes(),
    )
    .unwrap();
    assert!(!added.copied);
    assert!(added.name.starts_with("workflow-"));
    assert_eq!(
        std::fs::read_to_string(copy.join("kind.oj")).unwrap(),
        "mine"
    );
    assert!(add(&kinds, &shipped(), "x", b"{}").is_err());
    let files = std::fs::read_dir(copy.join("workflows")).unwrap().count();
    assert_eq!(files, 1);
    let fresh = scratch.0.join("fresh");
    assert!(add(&fresh.join("kinds"), &shipped(), "x", b"nope").is_err());
    assert!(!fresh.exists());
}

#[cfg(unix)]
#[test]
fn a_link_in_the_way_is_never_written_through() {
    let scratch = Scratch::new("link");
    let elsewhere = scratch.0.join("elsewhere");
    std::fs::create_dir_all(&elsewhere).unwrap();
    let project = scratch.0.join("project");
    std::fs::create_dir_all(&project).unwrap();
    std::os::unix::fs::symlink(&elsewhere, project.join("kinds")).unwrap();
    let file = exported(TXT2IMG).to_string();
    assert!(add(&project.join("kinds"), &shipped(), "x", file.as_bytes()).is_err());
    std::fs::remove_file(project.join("kinds")).unwrap();
    std::fs::create_dir_all(project.join("kinds")).unwrap();
    std::os::unix::fs::symlink(&elsewhere, project.join("kinds").join(KIND)).unwrap();
    assert!(add(&project.join("kinds"), &shipped(), "x", file.as_bytes()).is_err());
    std::fs::remove_file(project.join("kinds").join(KIND)).unwrap();
    std::fs::create_dir_all(project.join("kinds").join(KIND)).unwrap();
    std::os::unix::fs::symlink(
        &elsewhere,
        project.join("kinds").join(KIND).join("workflows"),
    )
    .unwrap();
    assert!(add(&project.join("kinds"), &shipped(), "x", file.as_bytes()).is_err());
    assert_eq!(std::fs::read_dir(&elsewhere).unwrap().count(), 0);
}

/// A workflow whose sampler takes `positive` and `negative` from the
/// links given, with `encoders` as its nodes 6 and 7 (or one node 6).
fn encoded(encoders: Value, positive: Value, negative: Value) -> Value {
    let mut g = json!({
        "4": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": "m.safetensors"}},
        "5": {"class_type": "EmptyLatentImage", "inputs": {"width": 1024, "height": 1024, "batch_size": 1}},
        "3": {"class_type": "KSampler", "inputs": {"seed": 1, "steps": 20, "cfg": 4.5, "sampler_name": "euler", "scheduler": "normal", "denoise": 1,
              "model": ["4", 0], "positive": positive, "negative": negative, "latent_image": ["5", 0]}},
        "8": {"class_type": "VAEDecode", "inputs": {"samples": ["3", 0], "vae": ["4", 2]}},
        "9": {"class_type": "SaveImage", "inputs": {"filename_prefix": "x", "images": ["8", 0]}}
    });
    for (id, node) in encoders.as_object().unwrap() {
        g[id] = node.clone();
    }
    g
}

#[test]
fn an_sd3_workflow_binds_all_three_texts_on_both_sides() {
    let g = encoded(
        json!({
            "6": {"class_type": "CLIPTextEncodeSD3", "inputs": {"clip_l": "a heron", "clip_g": "a heron", "t5xxl": "a heron in reeds",
                  "empty_padding": "none", "clip": ["4", 1]}},
            "7": {"class_type": "CLIPTextEncodeSD3", "inputs": {"clip_l": "blurry", "clip_g": "blurry", "t5xxl": "blurry",
                  "empty_padding": "none", "clip": ["4", 1]}}
        }),
        json!(["6", 0]),
        json!(["7", 0]),
    );
    let c = converted(&g);
    let out = value(&c);
    for (node, text) in [("6", "$prompt"), ("7", "$negative")] {
        for field in ["clip_l", "clip_g", "t5xxl"] {
            assert_eq!(
                out[node]["inputs"][field],
                json!(text),
                "node {node} {field}"
            );
        }
        // A choice from a list is a word in the file, and no prompt.
        assert_eq!(out[node]["inputs"]["empty_padding"], json!("none"));
    }
    assert!(c.bound.contains("prompt") && c.bound.contains("negative"));
}

/// Each stock encoder of ComfyUI (master, 2026-12-11) that encodes a
/// person's words for a picture: its class, the inputs that are those
/// words, and inputs of its own that must stay as they are.
fn stock_encoders() -> Vec<(&'static str, Vec<&'static str>, Value)> {
    vec![
        ("CLIPTextEncode", vec!["text"], json!({})),
        (
            "CLIPTextEncodeSDXL",
            vec!["text_g", "text_l"],
            json!({"width": 4096, "height": 4096, "crop_w": 0, "crop_h": 0, "target_width": 4096, "target_height": 4096}),
        ),
        (
            "CLIPTextEncodeSDXLRefiner",
            vec!["text"],
            json!({"ascore": 6.0, "width": 1024, "height": 1024}),
        ),
        (
            "CLIPTextEncodeSD3",
            vec!["clip_l", "clip_g", "t5xxl"],
            json!({"empty_padding": "empty_prompt"}),
        ),
        (
            "CLIPTextEncodeFlux",
            vec!["clip_l", "t5xxl"],
            json!({"guidance": 3.5}),
        ),
        (
            "CLIPTextEncodeHiDream",
            vec!["clip_l", "clip_g", "t5xxl", "llama"],
            json!({}),
        ),
        ("CLIPTextEncodeHunyuanDiT", vec!["bert", "mt5xl"], json!({})),
        (
            "CLIPTextEncodePixArtAlpha",
            vec!["text"],
            json!({"width": 1024, "height": 1024}),
        ),
        (
            "CLIPTextEncodeLumina2",
            vec!["user_prompt"],
            json!({"system_prompt": "superior"}),
        ),
        (
            "CLIPTextEncodeKandinsky5",
            vec!["clip_l", "qwen25_7b"],
            json!({}),
        ),
        (
            "CLIPTextEncodeControlnet",
            vec!["text"],
            json!({"conditioning": ["30", 0]}),
        ),
        (
            "TextEncodeQwenImageEdit",
            vec!["prompt"],
            json!({"image": ["31", 0]}),
        ),
        (
            "TextEncodeQwenImageEditPlus",
            vec!["prompt"],
            json!({"image1": ["31", 0]}),
        ),
        (
            "TextEncodeZImageOmni",
            vec!["prompt"],
            json!({"auto_resize_images": true}),
        ),
        ("TextEncodeMingImageEdit", vec!["prompt"], json!({})),
        ("TextEncodeJoyImageEdit", vec!["prompt"], json!({})),
        (
            "TextEncodeMOSSImageEdit",
            vec!["prompt"],
            json!({"edit_format": "moss-image-edit", "image_strength": 1.0}),
        ),
        (
            "PhotoMakerEncode",
            vec!["text"],
            json!({"image": ["31", 0]}),
        ),
    ]
}

#[test]
fn every_stock_text_encoder_binds_each_of_its_texts_on_both_sides_and_nothing_else() {
    for (class, texts, own) in stock_encoders() {
        let node = |words: &str| {
            let mut inputs = own.clone();
            inputs["clip"] = json!(["4", 1]);
            for t in &texts {
                inputs[*t] = json!(words);
            }
            json!({"class_type": class, "inputs": inputs})
        };
        let mut g = encoded(
            json!({"6": node("a heron"), "7": node("blurry")}),
            json!(["6", 0]),
            json!(["7", 0]),
        );
        g["30"] =
            json!({"class_type": "ConditioningZeroOut", "inputs": {"conditioning": ["7", 0]}});
        g["31"] = json!({"class_type": "LoadImage", "inputs": {"image": "ref.png"}});
        let c = converted(&g);
        let out = value(&c);
        for (id, text) in [("6", "$prompt"), ("7", "$negative")] {
            for t in &texts {
                assert_eq!(out[id]["inputs"][*t], json!(text), "{class} node {id} {t}");
            }
            for (name, kept) in own.as_object().unwrap() {
                assert_eq!(&out[id]["inputs"][name], kept, "{class} node {id} {name}");
            }
        }
    }
}

#[test]
fn an_encoder_that_gives_both_sides_binds_its_prompt_and_its_negative_by_slot() {
    for class in [
        "TextEncodeQwenImage21",
        "TextEncodeBooguEdit",
        "TextEncodeMageFlowEdit",
        "TextEncodeFibo2",
    ] {
        let node = json!({"6": {"class_type": class, "inputs": {"prompt": "a heron", "negative_prompt": "blurry",
            "width": 0, "height": 0, "batch_size": 1, "clip": ["4", 1]}}});
        let c = converted(&encoded(node.clone(), json!(["6", 0]), json!(["6", 1])));
        let out = value(&c);
        assert_eq!(out["6"]["inputs"]["prompt"], json!("$prompt"), "{class}");
        assert_eq!(
            out["6"]["inputs"]["negative_prompt"],
            json!("$negative"),
            "{class}"
        );
        assert!(
            !c.notes.iter().any(|n| n.contains("same text")),
            "{class}: {:?}",
            c.notes
        );
        // Its negative unused, it is kept; the sampler's negative is another node's.
        let mut g = encoded(node, json!(["6", 0]), json!(["7", 0]));
        g["7"] =
            json!({"class_type": "CLIPTextEncode", "inputs": {"text": "dull", "clip": ["4", 1]}});
        let out = value(&converted(&g));
        assert_eq!(out["6"]["inputs"]["prompt"], json!("$prompt"), "{class}");
        assert_eq!(
            out["6"]["inputs"]["negative_prompt"],
            json!("blurry"),
            "{class}"
        );
        assert_eq!(out["7"]["inputs"]["text"], json!("$negative"), "{class}");
    }
}
