//! Small workflows as ComfyUI saves them, and the nodes they become.

use oj_comfy::face::{self, Data, Face};
use oj_comfy::graph::{self, Classes, Graph};
use serde_json::{json, Value};

/// What a server says of the few node classes used here.
fn classes() -> Classes {
    let class = |required: Value, output: Value, ends: bool| json!({ "input": { "required": required }, "output": output, "output_node": ends });
    let words = json!(["STRING", { "multiline": true, "dynamicPrompts": true }]);
    let seed = json!(["INT", { "default": 0, "min": 0, "max": 1u64 << 60, "control_after_generate": true }]);
    let whole = |start: i64| json!(["INT", { "default": start, "min": 1, "max": 100 }]);
    let all = json!({
        "Model": class(json!({ "ckpt_name": [["a.safetensors"]] }), json!(["MODEL", "CLIP"]), false),
        "Words": class(json!({ "text": words, "clip": ["CLIP"] }), json!(["CONDITIONING"]), false),
        "Sampler": class(
            json!({
                "model": ["MODEL"], "seed": seed, "steps": whole(20),
                "sampler": [["euler", "heun"]],
                "positive": ["CONDITIONING"], "negative": ["CONDITIONING"], "image": ["IMAGE"],
            }),
            json!(["IMAGE"]), false,
        ),
        "Blur": class(json!({ "image": ["IMAGE"], "size": whole(3) }), json!(["IMAGE"]), false),
        "LoadImage": class(json!({ "image": [["x.png"], { "image_upload": true }] }), json!(["IMAGE", "MASK"]), false),
        "SaveImage": class(json!({ "images": ["IMAGE"], "filename_prefix": ["STRING", { "default": "ComfyUI" }] }), json!([]), true),
        "PreviewImage": class(json!({ "images": ["IMAGE"] }), json!([]), true),
        "Paid": json!({
            "input": { "required": { "model": ["COMFY_DYNAMICCOMBO_V3", { "options": [
                { "key": "small", "inputs": { "required": {} } },
                { "key": "large", "inputs": { "required": { "length": ["INT", { "default": 5 }] } } },
            ] }] } },
            "output": ["IMAGE"], "output_node": false, "api_node": true,
        }),
    });
    all.as_object().unwrap().clone()
}

/// A node on the canvas. Its inputs are `(name, type, link)`.
fn node(id: i64, class: &str, inputs: &[(&str, &str, i64)], values: Value) -> Value {
    let inputs: Vec<Value> = (inputs.iter())
        .map(|(name, kind, link)| json!({ "name": name, "type": kind, "link": link }))
        .collect();
    json!({ "id": id, "type": class, "mode": 0, "inputs": inputs, "widgets_values": values,
        "outputs": [{ "type": "IMAGE" }] })
}

/// A sampler with its two prompts, saved.
fn plain() -> Value {
    json!({
        "nodes": [
            node(1, "Model", &[], json!(["a.safetensors"])),
            node(2, "Words", &[("clip", "CLIP", 1)], json!(["blurry"])),
            node(3, "Words", &[("clip", "CLIP", 2)], json!(["a {red|blue} fox"])),
            node(4, "Sampler", &[
                ("model", "MODEL", 3), ("negative", "CONDITIONING", 4), ("positive", "CONDITIONING", 5),
                ("image", "IMAGE", 8),
            ], json!([42, "randomize", 25, "heun"])),
            node(5, "Blur", &[("image", "IMAGE", 6)], json!([7])),
            node(6, "SaveImage", &[("images", "IMAGE", 7)], json!(["fox"])),
            node(7, "LoadImage", &[], json!(["x.png", "image"])),
        ],
        "links": [
            [1, 1, 1, 2, 0, "CLIP"], [2, 1, 1, 3, 0, "CLIP"], [3, 1, 0, 4, 0, "MODEL"],
            [4, 2, 0, 4, 1, "CONDITIONING"], [5, 3, 0, 4, 2, "CONDITIONING"],
            [6, 4, 0, 5, 0, "IMAGE"], [7, 5, 0, 6, 0, "IMAGE"], [8, 7, 0, 4, 3, "IMAGE"],
        ],
    })
}

fn read(workflow: &Value) -> Graph {
    graph::read(workflow, &classes()).unwrap()
}

fn face_of(workflow: &Value) -> Face {
    face::face(workflow, &read(workflow), &classes())
}

fn ports(face: &Face) -> Vec<&str> {
    face.ins.iter().map(|i| i.port.as_str()).collect()
}

fn input<'a>(graph: &'a Graph, node: &str, name: &str) -> &'a Value {
    graph.nodes[node].inputs.get(name).unwrap_or(&Value::Null)
}

#[test]
fn widget_values_go_to_their_inputs_past_the_word_after_a_seed() {
    let graph = read(&plain());
    assert_eq!(input(&graph, "4", "seed"), 42);
    assert_eq!(input(&graph, "4", "steps"), 25);
    assert_eq!(input(&graph, "4", "sampler"), "heun");
    assert_eq!(input(&graph, "4", "positive"), &json!(["3", 0]));
    let api = graph.api();
    assert_eq!(api["6"]["class_type"], "SaveImage");
    // The form the server runs reads back as the same graph.
    let again = read(&api);
    assert_eq!(again.api(), api);
}

#[test]
fn a_bypassed_node_hands_on_and_a_muted_one_is_gone() {
    let mut workflow = plain();
    workflow["nodes"][4]["mode"] = json!(4);
    let graph = read(&workflow);
    assert!(!graph.nodes.contains_key("5"));
    assert_eq!(input(&graph, "6", "images"), &json!(["4", 0]));
    workflow["nodes"][4]["mode"] = json!(2);
    let graph = read(&workflow);
    assert_eq!(input(&graph, "6", "images"), &Value::Null);
}

#[test]
fn a_reroute_and_a_primitive_and_a_named_wire_are_followed() {
    let mut workflow = plain();
    let nodes = workflow["nodes"].as_array_mut().unwrap();
    nodes.push(node(8, "Reroute", &[("", "*", 6)], json!([])));
    nodes.push(node(9, "PrimitiveNode", &[], json!([33, "fixed"])));
    nodes.push(node(
        10,
        "SetNode",
        &[("IMAGE", "IMAGE", 9)],
        json!(["mine"]),
    ));
    nodes.push(node(11, "GetNode", &[], json!(["mine"])));
    nodes[4]["inputs"] = json!([
        { "name": "image", "type": "IMAGE", "link": 11 },
        { "name": "size", "type": "INT", "link": 10, "widget": { "name": "size" } },
    ]);
    workflow["links"].as_array_mut().unwrap().extend([
        json!([9, 8, 0, 10, 0, "IMAGE"]),
        json!([10, 9, 0, 5, 1, "INT"]),
        json!([11, 11, 0, 5, 0, "IMAGE"]),
    ]);
    let graph = read(&workflow);
    assert_eq!(input(&graph, "5", "image"), &json!(["4", 0]));
    assert_eq!(input(&graph, "5", "size"), 33);
}

/// A blueprint: one subgraph, a blur whose size its node shows.
fn blueprint() -> Value {
    let mut inner = node(
        5,
        "Blur",
        &[("image", "IMAGE", 1), ("size", "INT", 2)],
        json!([7]),
    );
    inner["inputs"][1]["widget"] = json!({ "name": "size" });
    json!({
        "nodes": [{
            "id": 57, "type": "sub", "mode": 0, "widgets_values": [12],
            "inputs": [
                { "name": "image", "type": "IMAGE,MASK", "link": null },
                { "name": "size", "label": "How soft", "type": "INT", "link": null, "widget": { "name": "size" } },
            ],
            "outputs": [{ "name": "IMAGE", "type": "IMAGE", "links": [] }],
        }],
        "links": [],
        "definitions": { "subgraphs": [{
            "id": "sub",
            "inputs": [
                { "name": "image", "type": "IMAGE", "linkIds": [1] },
                { "name": "size", "type": "INT", "linkIds": [2] },
            ],
            "outputs": [{ "name": "IMAGE", "type": "IMAGE", "linkIds": [3] }],
            "nodes": [inner],
            "links": [
                { "id": 1, "origin_id": -10, "origin_slot": 0, "target_id": 5, "target_slot": 0 },
                { "id": 2, "origin_id": -10, "origin_slot": 1, "target_id": 5, "target_slot": 1 },
                { "id": 3, "origin_id": 5, "origin_slot": 0, "target_id": -20, "target_slot": 0 },
            ],
        }] },
    })
}

#[test]
fn a_subgraph_opens_and_its_node_holds_the_value() {
    let graph = read(&blueprint());
    assert_eq!(input(&graph, "57:5", "size"), 12);
    assert_eq!(input(&graph, "57:5", "image"), &Value::Null);
}

#[test]
fn a_blueprint_gets_places_for_its_files() {
    let closed = face::closed(&blueprint()).unwrap();
    let face = face_of(&closed);
    assert_eq!(ports(&face), ["image", "how_soft"]);
    assert_eq!(face.ins[0].data, Data::Picture);
    assert_eq!(face.ins[0].start, "");
    assert_eq!(face.outs.len(), 1);
    assert_eq!(face.outs[0].port, "picture");
    // They stand beside the blueprint: what it takes on the left, what it makes on the right.
    let x = |class: &str| {
        let nodes = closed["nodes"].as_array().unwrap();
        let node = nodes.iter().find(|n| n["type"] == class).unwrap();
        node["pos"][0].as_f64().unwrap()
    };
    let own = closed["nodes"][0]["pos"][0].as_f64().unwrap_or(0.0);
    assert!(x("LoadImage") < own && own < x("SaveImage"));
    // A workflow of more than the one node is left as it is.
    assert!(face::closed(&plain()).is_none());
}

#[test]
fn a_workflow_nobody_set_up_shows_its_prompts_its_files_and_its_numbers() {
    let face = face_of(&plain());
    assert_eq!(ports(&face), ["prompt", "negative", "image", "steps"]);
    assert_eq!(face.words.as_deref(), Some("prompt"));
    assert_eq!(face.ins[0].start, "a {red|blue} fox");
    assert_eq!(
        face.seeds,
        [(("4".to_string(), "seed".to_string()), 1 << 60)]
    );
    assert_eq!(face.dynamic.len(), 2);
    assert!(face.missing.is_empty() && !face.costs);
}

#[test]
fn a_recipe_knows_where_the_saved_file_holds_each_value() {
    let mut workflow = plain();
    // The seed and the steps are saved as the same number.
    workflow["nodes"][3]["widgets_values"] = json!([25, "fixed", 25, "heun"]);
    let (graph, face) = (read(&workflow), face_of(&workflow));
    let recipe = face::recipe("Fox", &workflow, &graph, &face, &classes());
    let pens: Vec<&Value> = (recipe["ins"].as_array().unwrap().iter())
        .map(|i| &i["pen"])
        .collect();
    let (prompt, negative) = (json!([3, "0"]), json!([2, "0"]));
    let (picture, steps) = (json!([7, "0"]), json!([4, "2"]));
    assert_eq!(pens, [&prompt, &negative, &picture, &steps]);
    assert_eq!(recipe["outs"][0]["node"], "6");
}

#[test]
fn app_mode_says_exactly_which_sockets_there_are() {
    let mut workflow = plain();
    let nodes = workflow["nodes"].as_array_mut().unwrap();
    nodes.push(node(
        8,
        "PreviewImage",
        &[("images", "IMAGE", 6)],
        json!([]),
    ));
    workflow["extra"] = json!({ "linearData": {
        "inputs": [[4, "sampler"], ["3", "text"], [5, "size"], [4, "seed"], [99, "gone"]],
        "outputs": ["8"],
    } });
    let face = face_of(&workflow);
    // What is behind the blur alone does nothing for the output picked.
    assert_eq!(ports(&face), ["prompt", "sampler"]);
    assert_eq!(face.outs[0].node, "8");
    let offered = face::offered(&read(&workflow), &face, &classes());
    assert_eq!(offered["sampler"], ["euler", "heun"]);
}

#[test]
fn what_the_server_lacks_and_what_costs_is_said() {
    let mut workflow = plain();
    workflow["nodes"][0]["widgets_values"] = json!(["b.safetensors"]);
    workflow["nodes"][4]["type"] = json!("Unknown");
    let face = face_of(&workflow);
    assert!(face.missing.contains("Unknown"));
    let paid = json!({
        "1": { "class_type": "Paid", "inputs": { "model": "large", "model.length": 9 } },
        "2": { "class_type": "SaveImage", "inputs": { "images": ["1", 0], "filename_prefix": "a" } },
    });
    let face = face_of(&paid);
    assert!(face.costs);
    let mut gone = plain();
    gone["nodes"][0]["widgets_values"] = json!(["b.safetensors"]);
    assert!(face_of(&gone).missing.contains("b.safetensors"));
}

#[test]
fn a_node_the_server_lacks_hides_nothing_before_or_behind_it() {
    // On the way to what is saved.
    let mut workflow = plain();
    workflow["nodes"][4]["type"] = json!("Unknown");
    let face = face_of(&workflow);
    assert_eq!(ports(&face), ["prompt", "negative", "image", "steps"]);
    assert_eq!(face.outs[0].node, "6");
    // It saves itself: what goes into it is what comes out.
    let mut workflow = plain();
    workflow["nodes"][5]["type"] = json!("VideoCombine");
    let face = face_of(&workflow);
    assert_eq!(face.outs[0].port, "video");
    assert_eq!(ports(&face)[0], "prompt");
    assert!(face.missing.contains("VideoCombine"));
}

#[test]
fn the_manifest_is_one_the_core_reads() {
    let mut workflow = plain();
    workflow["nodes"][2]["widgets_values"] = json!(["a \"quoted\"\r\nfox \\ hen"]);
    let text = face::manifest("comfy.fox", &face_of(&workflow));
    let kind = oj_core::parse_kind(&text).unwrap();
    assert!(kind.job);
    let prompt = &kind.ins[0];
    assert_eq!(
        prompt.default,
        oj_core::Const::Text("a \"quoted\"\nfox \\ hen".into())
    );
    assert_eq!(kind.ins.last().unwrap().name, face::TAKE);
    assert_eq!(kind.outs[0].ty, "picture");
}
