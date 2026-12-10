// The canvas of a patch: a client of the engine that serves it.
//
// The page speaks the lines of the socket over the WebSocket door it was
// loaded from. It keeps no truth of its own: the patch on the paper is what
// the engine said with `is` and `op` lines, and an edit is an op the engine
// is asked for and may refuse.

"use strict";

const SVG = "http://www.w3.org/2000/svg";
const byId = (id) => document.getElementById(id);
const paper = byId("paper");
const world = byId("world");
const wires = byId("wires");
const notes = byId("notes");
const palette = byId("palette");
const find = byId("find");
const found = byId("found");

function make(tag, name, text) {
  const made = document.createElement(tag);
  if (name) made.className = name;
  if (text !== undefined) made.textContent = text;
  return made;
}

const blank = () => ({ nodes: new Map(), wires: [] });

const state = {
  kinds: new Map(), // id -> what `kinds` says of it
  patch: blank(),
  layout: blank(),
  auto: new Map(), // a place for each node the layout has none for
  held: null, // the node under the hand: { id, x, y }
  lift: null, // the drawing under the hand: { id, from, dx, dy } or { id, w, h }
  writing: null, // the drawing whose text is being written
  pen: null, // "arrow" or "ink" while the hand draws one
  values: new Map(), // "node.port" -> what the output holds
  watched: new Set(),
  view: { x: 0, y: 0, zoom: 1 },
  chosen: null, // { node }, { wire: its input } or { drawn }
  group: new Set(), // several chosen at once, as "node:<id>" and "drawn:<id>"
  shift: null, // a group that is being moved: { dx, dy, from: where each began }
  wiring: null, // a wire that hangs from a port: { side, node, port, carry, x, y }
  undo: [],
  redo: [],
  made: new Map(), // id -> { el, shape, ins, outs, fields, view }
  pointer: { x: innerWidth / 2, y: innerHeight / 2 },
};

// ---- The text of ops ------------------------------------------------------

// The words of a line. A text in quotes is one word, spaces and all.
function words(line) {
  const out = [];
  let word = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      word += c;
      if (c === "\\") word += line[++i] ?? "";
      else if (c === '"') quoted = false;
    } else if (c === '"') {
      quoted = true;
      word += c;
    } else if (c === " " || c === "\t") {
      if (word) out.push(word);
      word = "";
    } else word += c;
  }
  if (word) out.push(word);
  return out;
}

// "node.port" in two: a node's id may hold dots, a port's name does not.
function split(ref) {
  const dot = ref.lastIndexOf(".");
  return [ref.slice(0, dot), ref.slice(dot + 1)];
}

const unquote = (value) =>
  value.startsWith('"') ? value.slice(1, -1).replace(/\\(.)/g, (_, c) => (c === "n" ? "\n" : c)) : value;
const quote = (text) =>
  '"' + text.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n") + '"';

// Take one op into a patch or a layout, as the engine did.
function apply(doc, line) {
  const w = words(line);
  switch (w[0]) {
    case "node": {
      const sets = new Map();
      for (const word of w.slice(3)) {
        const at = word.indexOf("=");
        if (at > 0) sets.set(word.slice(0, at), word.slice(at + 1));
      }
      doc.nodes.set(w[1], { kind: w[2], sets });
      break;
    }
    case "del":
      doc.nodes.delete(w[1]);
      doc.wires = doc.wires.filter((wire) => split(wire.from)[0] !== w[1] && split(wire.to)[0] !== w[1]);
      break;
    case "wire":
      doc.wires = doc.wires.filter((wire) => wire.to !== w[3]);
      doc.wires.push({ from: w[1], to: w[3] });
      break;
    case "unwire":
      doc.wires = doc.wires.filter((wire) => wire.to !== w[1]);
      break;
    case "set": {
      const [node, port] = split(w[1]);
      doc.nodes.get(node)?.sets.set(port, w.slice(2).join(" "));
      break;
    }
    case "unset": {
      const [node, port] = split(w[1]);
      doc.nodes.get(node)?.sets.delete(port);
      break;
    }
    case "kind": {
      // What the new kind does not have comes as unset and unwire ops after.
      const node = doc.nodes.get(w[1]);
      if (node) node.kind = w[2];
      break;
    }
  }
}

// ---- Talking to the engine -------------------------------------------------

let socket = null;
let waiting = []; // requests that are not answered yet, oldest first
let tries = 0;
let shown = false; // whether the patch was fitted to the window once

function link(now, text) {
  const line = byId("link");
  line.dataset.state = now;
  line.textContent = text;
}

function open() {
  const word = decodeURIComponent(location.hash.slice(1));
  if (!word) {
    link("gone", "no word for the engine");
    say("Open this page with the link that  oj canvas <patch>  prints.", "refused");
    return;
  }
  socket = new WebSocket(`ws://${location.host}`);
  let greeted = false;
  let turned = false;
  socket.onopen = async () => {
    const hello = await ask(`hello oj 1 ${word}`);
    if (hello.gone) return;
    if (!hello.ok) {
      turned = true;
      return;
    }
    greeted = true;
    tries = 0;
    link("live", "with the engine");
    state.made.forEach((made) => made.el.remove());
    state.made.clear();
    state.undo = [];
    state.redo = [];
    await load();
  };
  socket.onmessage = (message) => String(message.data).split("\n").forEach(hear);
  socket.onclose = () => {
    for (const request of waiting) request.done({ ok: false, lines: [], gone: true });
    waiting = [];
    if (turned || (!greeted && tries > 2 && !state.made.size)) {
      link("gone", "turned away");
      say("The engine does not take this link any more. Run  oj canvas <patch>  for a new one.", "refused");
      return;
    }
    link("gone", "the engine is not answering; trying again");
    setTimeout(open, Math.min(5000, 400 * 2 ** tries++));
  };
}

// Say a line and wait for what is answered: { ok, lines: [{ head, rest }] }.
function ask(line) {
  return new Promise((done) => {
    if (!socket || socket.readyState !== WebSocket.OPEN) return done({ ok: false, lines: [], gone: true });
    waiting.push({ lines: [], done });
    socket.send(line);
  });
}

function hear(line) {
  if (!line) return;
  const gap = line.indexOf(" ");
  const head = gap < 0 ? line : line.slice(0, gap);
  const rest = gap < 0 ? "" : line.slice(gap + 1);
  switch (head) {
    case "ok":
    case "refused": {
      const request = waiting.shift();
      if (request) request.done({ ok: head === "ok", lines: request.lines });
      break;
    }
    case "undo":
    case "is":
    case "kind":
    case "at":
    case "why":
    case "pixels":
      waiting[0]?.lines.push({ head, rest });
      break;
    case "op":
      apply(state.patch, rest);
      drawSoon();
      // The node played may be the one taken out: the keys move on.
      showPlay();
      break;
    case "layout":
      apply(state.layout, rest);
      drawSoon();
      break;
    case "value": {
      const at = rest.indexOf(" ");
      state.values.set(rest.slice(0, at), rest.slice(at + 1));
      showValue(rest.slice(0, at));
      showTransport();
      break;
    }
    case "failed":
    case "print":
    case "problem":
      tell(head, rest);
      break;
    case "reloaded":
      load();
      break;
    case "played": {
      // Another client played a node this page plays: its keys light up.
      const [node, what, key] = rest.split(" ");
      if (node !== played.node || (what !== "on" && what !== "off")) break;
      // Another client let all its keys go: which those were is not said,
      // so every light goes out but those of keys this page holds.
      if (key === "all") showOwnLights();
      else light(Number(key), what === "on" ? 1 : -1);
      break;
    }
  }
}

const reasons = (answer) =>
  answer.lines
    .filter((line) => line.head === "why")
    .map((line) => line.rest)
    .join("; ");

async function load() {
  const [kinds, patch, layout] = await Promise.all([ask("kinds"), ask("patch"), ask("layout")]);
  if (kinds.gone || patch.gone || layout.gone) return;
  state.kinds = new Map();
  for (const line of kinds.lines) {
    try {
      const kind = JSON.parse(line.rest);
      state.kinds.set(kind.id, kind);
    } catch {
      // A line that is not a kind is not one the page can draw.
    }
  }
  state.patch = blank();
  for (const line of patch.lines) apply(state.patch, line.rest);
  state.layout = blank();
  if (layout.ok) for (const line of layout.lines) apply(state.layout, line.rest);
  else tell("problem", `the layout cannot be read: ${reasons(layout)}`);
  // The kinds may be new ones: every node is drawn again.
  state.made.forEach((made) => made.el.remove());
  state.made.clear();
  state.watched.clear();
  draw();
  showPlay();
  if (!shown) fit();
  shown = true;
}

// Ask for ops one after another. What is answered undoes them, last first.
// They are one edit: when the engine refuses one of them, those before it
// are taken back, so that a refused edit leaves the patch as it was.
async function run(lines) {
  let back = [];
  for (const line of lines) {
    const answer = await ask(line);
    if (!answer.ok) {
      if (!answer.gone) tell("refused", reasons(answer) || `the engine refused: ${line}`);
      for (const undo of back) await ask(undo);
      return [];
    }
    const before = line.startsWith("layout ") ? "layout " : "";
    const undo = answer.lines.filter((l) => l.head === "undo").map((l) => before + l.rest);
    back = [...undo, ...back];
  }
  return back;
}

async function act(lines) {
  const back = await run(lines);
  if (back.length) {
    state.undo.push(back);
    state.redo = [];
  }
  buttons();
  return back.length > 0;
}

async function step(from, to) {
  const lines = from.pop();
  if (!lines) return;
  const back = await run(lines);
  if (back.length) to.push(back);
  buttons();
}

function buttons() {
  byId("undo").disabled = !state.undo.length;
  byId("redo").disabled = !state.redo.length;
}

// ---- What the engine said, for the eye --------------------------------------

let quiet = 0;

function say(text, how) {
  const said = byId("said");
  said.textContent = text;
  said.className = how ?? "";
  clearTimeout(quiet);
  if (text) quiet = setTimeout(() => say(""), 9000);
}

function tell(head, text) {
  const log = byId("log");
  const words = { refused: "Refused", failed: "Failed", print: "", problem: "Problem" }[head];
  const line = words ? `${words}: ${text}` : text;
  log.append(make("li", head, line));
  while (log.children.length > 200) log.firstChild.remove();
  byId("count").textContent = String(log.children.length);
  say(line, head === "print" ? "" : "refused");
}

// ---- Numbers that can be turned ----------------------------------------------

const turns = (port) => port.type === "number" && port.min !== undefined && port.max !== undefined && port.max > port.min;
// A range that spans a hundredfold or more is felt in ratios, like pitch.
const ratio = (port) => port.min > 0 && port.max / port.min >= 100;
const clamp = (v, low, high) => Math.min(high, Math.max(low, v));

function toShare(port, value) {
  const v = clamp(value, port.min, port.max);
  const share = ratio(port)
    ? Math.log(v / port.min) / Math.log(port.max / port.min)
    : (v - port.min) / (port.max - port.min);
  return clamp(share, 0, 1);
}

function fromShare(port, share) {
  const s = clamp(share, 0, 1);
  const v = ratio(port) ? port.min * (port.max / port.min) ** s : port.min + (port.max - port.min) * s;
  return clamp(Number(v.toPrecision(3)), port.min, port.max);
}

function short(text) {
  const n = Number(text);
  if (text === "" || Number.isNaN(n)) return text;
  return Math.abs(n) >= 1000 ? String(Math.round(n)) : String(Number(n.toPrecision(3)));
}

function fill(field, port, text) {
  if (!turns(port)) return;
  const n = Number(text === "" ? port.default : text);
  field.style.backgroundSize = `${Number.isNaN(n) ? 0 : toShare(port, n) * 100}% 100%`;
}

// ---- Drawing -----------------------------------------------------------------

const KNOWN = ["audio", "number", "text", "picture", "colour"];
const carry = (port) => `t-${KNOWN.includes(port.type) ? port.type : "other"}`;
const isWired = (input) => state.patch.wires.some((wire) => wire.to === input);

function inRow(id, port, made) {
  const row = make("div", "row in");
  const dot = make("button", `port ${carry(port)}`);
  dot.type = "button";
  dot.dataset.side = "in";
  dot.dataset.node = id;
  dot.dataset.port = port.name;
  dot.setAttribute("aria-label", `input ${port.name} of ${id}`);
  row.append(dot, make("span", "pname", port.name));
  const typed = port.flow === "value" && ["number", "colour", "text"].includes(port.type);
  if (typed && !isWired(`${id}.${port.name}`)) {
    const field = make("input", "field");
    field.type = "text";
    field.spellcheck = false;
    field.autocomplete = "off";
    field.dataset.node = id;
    field.dataset.port = port.name;
    field.setAttribute("aria-label", `${port.name} of ${id}${port.unit ? `, in ${port.unit}` : ""}`);
    if (port.default !== undefined) field.placeholder = short(unquote(String(port.default)));
    if (port.type === "number") field.inputMode = "decimal";
    else field.classList.add("wide");
    if (turns(port)) field.classList.add("turns");
    row.append(field);
    row.append(make("span", "unit", port.unit ?? ""));
    made.fields.set(port.name, { field, port });
  }
  made.ins.set(port.name, { row, dot, port });
  return row;
}

function outRow(id, port, made) {
  const row = make("div", "row out");
  const live = make("span", "live");
  const dot = make("button", `port ${carry(port)}`);
  dot.type = "button";
  dot.dataset.side = "out";
  dot.dataset.node = id;
  dot.dataset.port = port.name;
  dot.setAttribute("aria-label", `output ${port.name} of ${id}`);
  row.append(live, make("span", "pname", port.name), dot);
  made.outs.set(port.name, { row, dot, live, port });
  return row;
}

// What decides how a node is built: its kind and which inputs hang on a wire.
function shapeOf(id, node) {
  const hung = state.patch.wires.filter((wire) => split(wire.to)[0] === id).map((wire) => wire.to);
  return `${node.kind}|${hung.sort().join(",")}`;
}

function build(id, node) {
  const kind = state.kinds.get(node.kind);
  const el = make("article", "node");
  el.dataset.id = id;
  el.tabIndex = 0;
  el.setAttribute("aria-label", `${id}, a ${node.kind}`);
  const head = make("header", "head");
  head.append(make("span", "name", id), make("span", "kind", node.kind));
  const rows = make("div", "rows");
  const made = { el, shape: shapeOf(id, node), ins: new Map(), outs: new Map(), fields: new Map() };
  if (!kind) el.classList.add("unknown");
  for (const port of kind?.in ?? []) rows.append(inRow(id, port, made));
  for (const port of kind?.out ?? []) rows.append(outRow(id, port, made));
  el.append(head, rows);
  // A node that makes a picture shows it, and so does one that only takes
  // one in, like a picture.out.
  const makes = (kind?.out ?? []).find((port) => port.type === "picture");
  const takes = kind?.out?.length ? undefined : (kind?.in ?? []).find((port) => port.type === "picture");
  if (makes || takes) {
    const view = make("canvas", "view");
    view.width = 160;
    view.height = 90;
    view.setAttribute("role", "img");
    view.setAttribute("aria-label", `the picture of ${id}`);
    el.append(view);
    made.view = { canvas: view, out: makes?.name, input: takes?.name, busy: false, last: "" };
  }
  return made;
}

function place(id) {
  if (state.held?.id === id) return state.held;
  const began = state.shift?.from.get(`node:${id}`);
  if (began) return { x: began.x + state.shift.dx, y: began.y + state.shift.dy };
  const put = state.layout.nodes.get(id);
  if (put?.kind === "place") return { x: Number(put.sets.get("x") ?? 0), y: Number(put.sets.get("y") ?? 0) };
  return state.auto.get(id) ?? { x: 0, y: 0 };
}

const hasPlace = (id) => state.layout.nodes.get(id)?.kind === "place";

// A place for every node that has none: in columns along the wires the
// first time, and under everything for a node that comes later, so that
// nothing on the paper moves by itself.
function settle() {
  for (const id of state.auto.keys()) if (!state.patch.nodes.has(id) || hasPlace(id)) state.auto.delete(id);
  const loose = [...state.patch.nodes.keys()].filter((id) => !hasPlace(id) && !state.auto.has(id));
  if (!loose.length) return;
  const height = (id) => state.made.get(id)?.el.offsetHeight ?? 120;
  const settled = [...state.patch.nodes.keys()].filter((id) => !loose.includes(id));
  if (settled.length) {
    let y = Math.max(...settled.map((id) => place(id).y + height(id))) + 40;
    const x = Math.min(...settled.map((id) => place(id).x));
    for (const id of loose) {
      state.auto.set(id, { x, y });
      y += height(id) + 32;
    }
    return;
  }
  const depth = new Map();
  const deep = (id, seen) => {
    if (depth.has(id)) return depth.get(id);
    if (seen.has(id)) return 0;
    seen.add(id);
    const feeds = state.patch.wires.filter((wire) => split(wire.to)[0] === id).map((wire) => split(wire.from)[0]);
    const d = feeds.length ? 1 + Math.max(...feeds.map((from) => deep(from, seen))) : 0;
    depth.set(id, d);
    return d;
  };
  const columns = [];
  for (const id of loose) (columns[deep(id, new Set())] ??= []).push(id);
  let x = 40;
  for (const column of columns) {
    if (!column) continue;
    let y = 40;
    for (const id of column) {
      state.auto.set(id, { x, y });
      y += height(id) + 32;
    }
    x += Math.max(...column.map((id) => state.made.get(id)?.el.offsetWidth ?? 190)) + 70;
  }
}

function portAt(id, side, name) {
  const made = state.made.get(id);
  const found = (side === "in" ? made?.ins : made?.outs)?.get(name);
  if (!found) return null;
  const at = place(id);
  return {
    x: at.x + (side === "in" ? 0 : made.el.offsetWidth),
    y: at.y + found.row.offsetTop + found.row.offsetHeight / 2,
    carry: carry(found.port),
    dot: found.dot,
  };
}

function curve(a, b) {
  const reach = Math.max(36, Math.abs(b.x - a.x) / 2);
  return `M${a.x} ${a.y} C${a.x + reach} ${a.y} ${b.x - reach} ${b.y} ${b.x} ${b.y}`;
}

function drawWires() {
  wires.replaceChildren();
  state.made.forEach((made) => {
    made.ins.forEach((input) => input.dot.classList.remove("wired"));
    made.outs.forEach((output) => output.dot.classList.remove("wired"));
  });
  for (const wire of state.patch.wires) {
    const [from, output] = split(wire.from);
    const [to, input] = split(wire.to);
    const a = portAt(from, "out", output);
    const b = portAt(to, "in", input);
    if (!a || !b) continue;
    a.dot.classList.add("wired");
    b.dot.classList.add("wired");
    const group = document.createElementNS(SVG, "g");
    group.setAttribute("class", `${a.carry}${state.chosen?.wire === wire.to ? " chosen" : ""}`);
    for (const name of ["halo", "wire", "hit"]) {
      const path = document.createElementNS(SVG, "path");
      path.setAttribute("class", name);
      path.setAttribute("d", curve(a, b));
      if (name === "hit") path.dataset.to = wire.to;
      group.append(path);
    }
    wires.append(group);
  }
  const hangs = state.wiring;
  if (hangs) {
    const from = portAt(hangs.node, hangs.side, hangs.port);
    if (from) {
      const path = document.createElementNS(SVG, "path");
      path.setAttribute("class", `wire loose ${hangs.carry}`);
      path.setAttribute("d", hangs.side === "out" ? curve(from, hangs) : curve(hangs, from));
      wires.append(path);
    }
  }
}

// ---- Pictures ------------------------------------------------------------------

// The output whose picture a node shows.
function pictured(id, view) {
  if (view.out) return `${id}.${view.out}`;
  return state.patch.wires.find((wire) => wire.to === `${id}.${view.input}`)?.from;
}

function paint(view, rest) {
  if (rest === view.last) return;
  view.last = rest;
  const [, size, coded] = rest.split(" ");
  const [width, height] = (size ?? "").split("x").map(Number);
  const brush = view.canvas.getContext("2d");
  if (!width || !height || !coded) return brush.clearRect(0, 0, view.canvas.width, view.canvas.height);
  const bytes = Uint8ClampedArray.from(atob(coded), (c) => c.charCodeAt(0));
  if (bytes.length !== width * height * 4) return;
  // The frame of a picture keeps its shape, so a picture of another shape
  // moves nothing on the paper.
  if (view.canvas.width !== width || view.canvas.height !== height) Object.assign(view.canvas, { width, height });
  brush.putImageData(new ImageData(bytes, width, height), 0, 0);
}

// Pictures are asked for, a few times a second, while the page is looked at.
setInterval(() => {
  if (document.hidden || !socket || socket.readyState !== WebSocket.OPEN) return;
  for (const [id, made] of state.made) {
    const view = made.view;
    if (!view || view.busy) continue;
    const ref = pictured(id, view);
    // A picture.out that nothing is wired into shows nothing.
    if (!ref) {
      paint(view, "");
      continue;
    }
    view.busy = true;
    ask(`pixels ${ref} 160`).then((answer) => {
      view.busy = false;
      // The wire may have gone while the engine answered.
      if (pictured(id, view) !== ref) return paint(view, "");
      const line = answer.lines.find((l) => l.head === "pixels");
      if (line) paint(view, line.rest);
    });
  }
}, 250);

// ---- What the layout draws -------------------------------------------------------

// A colour is linear light, as a patch writes it. One that is not set is
// left to the page, which draws in ink.
function tint(text) {
  if (!text) return "";
  const [r, g, b, a = 1] = text.split(",").map(Number);
  return `color(srgb-linear ${r} ${g} ${b} / ${a})`;
}

function drawNotes() {
  const number = (node, key, otherwise) => {
    const n = Number(node.sets.get(key) ?? otherwise);
    return Number.isNaN(n) ? otherwise : n;
  };
  const text = (node, key) => unquote(node.sets.get(key) ?? "");
  // Where a drawing is, with the hand that may be moving it.
  const lifted = (id) => {
    if (state.lift?.id === id) return state.lift;
    const began = state.shift?.from.get(`drawn:${id}`);
    return began ? { from: began, dx: state.shift.dx, dy: state.shift.dy } : null;
  };
  // A lifted drawing is counted from where it was when the hand took it, so
  // that a place written meanwhile is not moved a second time.
  const spot = (id, node) => {
    const lift = lifted(id);
    if (lift?.from) return { x: lift.from.x + lift.dx, y: lift.from.y + lift.dy };
    return { x: number(node, "x", 0), y: number(node, "y", 0) };
  };
  // The middle of anything an arrow may point at.
  const middle = (id) => {
    const made = state.made.get(id);
    if (made) {
      const at = place(id);
      const [hw, hh] = [made.el.offsetWidth / 2, made.el.offsetHeight / 2];
      return { x: at.x + hw, y: at.y + hh, hw, hh };
    }
    const drawn = state.layout.nodes.get(id);
    if (!drawn) return null;
    const box = boxes.get(id);
    const at = spot(id, drawn);
    const [hw, hh] = [(box?.offsetWidth ?? 0) / 2, (box?.offsetHeight ?? 0) / 2];
    return { x: at.x + hw, y: at.y + hh, hw, hh };
  };
  // An arrow stops at the edge of what it points at, where its head is seen.
  const edge = (p, q) => {
    if (!p.hw) return p;
    const [dx, dy] = [q.x - p.x, q.y - p.y];
    const t = Math.min(dx ? (p.hw + 6) / Math.abs(dx) : Infinity, dy ? (p.hh + 6) / Math.abs(dy) : Infinity);
    return t >= 1 ? p : { x: p.x + dx * t, y: p.y + dy * t };
  };
  const svg = (into, name, set) => {
    const made = document.createElementNS(SVG, name);
    for (const [key, value] of Object.entries(set)) if (value !== "") made.setAttribute(key, value);
    into.append(made);
    return made;
  };
  const boxes = new Map(); // the boxes and notes that are drawn, for arrows to find
  const strokes = []; // arrows and ink, drawn once every box has its size
  const items = [...state.layout.nodes].filter(([, node]) => node.kind.startsWith("draw."));
  // Lowest first, whatever the kind; items of one height in the order of their names.
  items.sort(([a, x], [b, y]) => number(x, "z", 0) - number(y, "z", 0) || (a < b ? -1 : a > b ? 1 : 0));
  const focused = document.activeElement?.dataset?.drawn;
  notes.replaceChildren();
  // A drawing can be chosen, by the hand or by the keyboard.
  const known = (el, id, what) => {
    el.dataset.drawn = id;
    el.tabIndex = 0;
    el.setAttribute("role", "group");
    el.setAttribute("aria-label", what);
    el.classList.toggle("chosen", isChosen("drawn", id));
    notes.append(el);
  };
  for (const [id, node] of items) {
    const { x, y } = spot(id, node);
    const colour = tint(node.sets.get("colour"));
    if (node.kind === "draw.rect") {
      const box = make("div", "box");
      Object.assign(box.style, {
        left: `${x}px`,
        top: `${y}px`,
        width: `${lifted(id)?.w ?? number(node, "w", 200)}px`,
        height: `${lifted(id)?.h ?? number(node, "h", 120)}px`,
        borderWidth: `${number(node, "line", 1)}px`,
        borderColor: colour,
        borderRadius: `${number(node, "round", 0)}px`,
        background: tint(node.sets.get("fill")),
        color: colour,
      });
      if (text(node, "text") && state.writing !== id) box.append(make("span", "", text(node, "text")));
      known(box, id, `box ${id}: ${text(node, "text")}`);
      boxes.set(id, box);
    } else if (node.kind === "draw.text") {
      const note = make("div", "note", text(node, "text"));
      Object.assign(note.style, { left: `${x}px`, top: `${y}px`, fontSize: `${number(node, "size", 16)}px`, color: colour });
      if (number(node, "w", 0) > 0) note.style.width = `${number(node, "w", 0)}px`;
      if (state.writing === id) note.classList.add("hid");
      known(note, id, `note ${id}: ${text(node, "text")}`);
      boxes.set(id, note);
    } else if (node.kind === "draw.arrow" || node.kind === "draw.ink") {
      const stroke = document.createElementNS(SVG, "svg");
      stroke.setAttribute("class", "stroke");
      known(stroke, id, `${node.kind === "draw.ink" ? "ink" : "arrow"} ${id}`);
      strokes.push({ node, stroke, x, y, colour });
    }
  }
  for (const { node, stroke, x, y, colour } of strokes) {
    const id = stroke.dataset.drawn;
    if (node.kind === "draw.arrow") {
      const start = middle(text(node, "from")) ?? { x, y };
      const lift = lifted(id);
      const far = lift?.from ? { x: lift.from.x2 + lift.dx, y: lift.from.y2 + lift.dy } : { x: number(node, "x2", 100), y: number(node, "y2", 0) };
      const stop = middle(text(node, "to")) ?? far;
      const [a, b] = [edge(start, stop), edge(stop, start)];
      const line = number(node, "line", 1);
      const turn = Math.atan2(b.y - a.y, b.x - a.x);
      const barb = (by) => `${b.x - Math.cos(turn + by) * (8 + line * 3)} ${b.y - Math.sin(turn + by) * (8 + line * 3)}`;
      svg(stroke, "path", { d: `M${a.x} ${a.y} L${b.x} ${b.y} M${barb(0.45)} L${b.x} ${b.y} L${barb(-0.45)}`, stroke: colour, "stroke-width": line });
      svg(stroke, "path", { class: "hit", d: `M${a.x} ${a.y} L${b.x} ${b.y}` });
      if (text(node, "text")) {
        svg(stroke, "text", { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 - 6, fill: colour }).textContent = text(node, "text");
      }
    } else {
      const points = text(node, "points").split(/\s+/).filter(Boolean).map((point) => point.split(",").map(Number));
      const good = points.filter((point) => point.length === 2 && !point.some(Number.isNaN));
      const line = good.map(([px, py]) => `${x + px},${y + py}`).join(" ");
      svg(stroke, "polyline", { points: line, stroke: colour, "stroke-width": number(node, "line", 2) });
      svg(stroke, "polyline", { class: "hit", points: line });
    }
  }
  if (focused) notes.querySelector(`[data-drawn="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  showLook();
}

function showValue(ref) {
  const [id, name] = split(ref);
  const live = state.made.get(id)?.outs.get(name);
  if (!live) return;
  const value = state.values.get(ref) ?? "";
  live.live.className = "live";
  live.live.style.background = "";
  if (live.port.type === "colour" && value) {
    live.live.className = "live swatch";
    live.live.textContent = "";
    live.live.style.background = tint(value);
    live.live.dataset.hint = value;
  } else if (value.startsWith("picture ")) live.live.textContent = value.slice(8).replace("x", "×");
  else live.live.textContent = short(unquote(value));
}

function showFields(id) {
  const made = state.made.get(id);
  const node = state.patch.nodes.get(id);
  if (!made || !node) return;
  made.fields.forEach(({ field, port }, name) => {
    if (field === document.activeElement || drag?.field === field) return;
    const set = node.sets.get(name) ?? "";
    field.value = port.type === "number" ? set : unquote(set);
    field.classList.remove("bad");
    fill(field, port, set);
  });
}

let due = false;
function drawSoon() {
  if (due) return;
  due = true;
  requestAnimationFrame(() => {
    due = false;
    draw();
  });
}

function draw() {
  const focused = document.activeElement?.closest?.(".node")?.dataset.id;
  for (const [id, made] of state.made) {
    const node = state.patch.nodes.get(id);
    if (node && made.shape === shapeOf(id, node)) continue;
    made.el.remove();
    state.made.delete(id);
  }
  for (const [id, node] of state.patch.nodes) {
    if (!state.made.has(id)) {
      const made = build(id, node);
      state.made.set(id, made);
      world.append(made.el);
      if (id === focused) made.el.focus({ preventScroll: true });
      for (const name of made.outs.keys()) showValue(`${id}.${name}`);
    }
    showFields(id);
  }
  settle();
  for (const key of state.group) {
    const id = key.slice(key.indexOf(":") + 1);
    if (!(key.startsWith("node:") ? state.patch.nodes : state.layout.nodes).has(id)) state.group.delete(key);
  }
  lay();
  if (state.chosen?.node && !state.patch.nodes.has(state.chosen.node)) state.chosen = null;
  if (state.chosen?.wire && !isWired(state.chosen.wire)) state.chosen = null;
  if (state.chosen?.drawn && !state.layout.nodes.has(state.chosen.drawn)) state.chosen = null;
  drawWires();
  drawNotes();
  watch();
  showTransport();
  byId("empty").hidden = state.patch.nodes.size > 0 || !socket || socket.readyState !== WebSocket.OPEN;
}

// The outputs of the transport that the bar reads.
const TRANSPORT_READS = ["playing", "counting", "bpm", "bar_number", "beat_number"];

// Ask to be told what every output that holds a value holds: at most 400,
// and beyond them the outputs of the transport the bar shows, which it must
// read to say whether it plays.
function watch() {
  const bar = theTransport();
  for (const ref of state.watched) {
    if (state.made.get(split(ref)[0])?.outs.has(split(ref)[1])) continue;
    state.watched.delete(ref);
    state.values.delete(ref);
    ask(`unwatch ${ref}`);
  }
  for (const [id, made] of state.made) {
    for (const [name, output] of made.outs) {
      const ref = `${id}.${name}`;
      if (output.port.flow !== "value" || state.watched.has(ref)) continue;
      if (state.watched.size >= 400 && !(id === bar && TRANSPORT_READS.includes(name))) continue;
      state.watched.add(ref);
      ask(`watch ${ref}`);
    }
  }
}

function view() {
  const { x, y, zoom } = state.view;
  world.style.transform = `translate(${x}px, ${y}px) scale(${zoom})`;
  paper.style.backgroundSize = `${24 * zoom}px ${24 * zoom}px`;
  paper.style.backgroundPosition = `${x}px ${y}px`;
  byId("zoom").textContent = `${Math.round(zoom * 100)}%`;
}

const toWorld = (x, y) => ({ x: (x - state.view.x) / state.view.zoom, y: (y - state.view.y) / state.view.zoom });

function zoomAt(x, y, by) {
  const zoom = clamp(state.view.zoom * by, 0.2, 2.5);
  const at = toWorld(x, y);
  state.view = { zoom, x: x - at.x * zoom, y: y - at.y * zoom };
  view();
}

function fit() {
  const boxes = [...state.made].map(([id, made]) => ({ ...place(id), w: made.el.offsetWidth, h: made.el.offsetHeight }));
  for (const drawn of notes.children) {
    // An arrow or a line of ink says where it is in the units of the paper.
    const stroke = drawn.matches("svg") ? drawn.getBBox() : null;
    if (stroke) boxes.push({ x: stroke.x, y: stroke.y, w: stroke.width, h: stroke.height });
    else boxes.push({ x: drawn.offsetLeft, y: drawn.offsetTop, w: drawn.offsetWidth, h: drawn.offsetHeight });
  }
  if (!boxes.length) {
    state.view = { x: 0, y: 0, zoom: 1 };
    return view();
  }
  const left = Math.min(...boxes.map((b) => b.x));
  const top = Math.min(...boxes.map((b) => b.y));
  const wide = Math.max(...boxes.map((b) => b.x + b.w)) - left;
  const high = Math.max(...boxes.map((b) => b.y + b.h)) - top;
  const zoom = clamp(Math.min((innerWidth - 80) / wide, (innerHeight - 190) / high, 1), 0.2, 1);
  state.view = {
    zoom,
    x: (innerWidth - wide * zoom) / 2 - left * zoom,
    y: Math.max(80, (innerHeight - high * zoom) / 2) - top * zoom,
  };
  view();
}

// ---- Editing -----------------------------------------------------------------

// Whether a node or a drawing is chosen, alone or with others.
const isChosen = (what, id) => state.chosen?.[what] === id || state.group.has(`${what}:${id}`);

// Put every node where it is, and mark what is chosen.
function lay() {
  for (const [id, made] of state.made) {
    const at = place(id);
    made.el.style.left = `${at.x}px`;
    made.el.style.top = `${at.y}px`;
    made.el.classList.toggle("chosen", isChosen("node", id));
  }
}

function marks() {
  showPlay();
  for (const [id, made] of state.made) made.el.classList.toggle("chosen", isChosen("node", id));
  for (const drawn of notes.children) drawn.classList.toggle("chosen", isChosen("drawn", drawn.dataset.drawn));
  drawWires();
  showLook();
}

// ---- How a drawing looks -----------------------------------------------------

// The drawings that are chosen, alone or with others.
function chosenDrawn() {
  const ids = [...state.group].filter((key) => key.startsWith("drawn:")).map((key) => key.slice(6));
  if (state.chosen?.drawn) ids.push(state.chosen.drawn);
  return ids.filter((id) => state.layout.nodes.has(id));
}

function showLook() {
  const nodes = chosenDrawn().map((id) => state.layout.nodes.get(id));
  byId("look").hidden = !nodes.length;
  const rects = nodes.filter((node) => node.kind === "draw.rect");
  byId("filled").hidden = !rects.length;
  byId("filled").setAttribute("aria-pressed", String(rects.length > 0 && rects.every((node) => node.sets.has("fill"))));
}

// A colour of the page's theme, by the name of its variable, as the linear
// light a layout writes. The browser reads the colour, however it is written.
function linear(name) {
  const brush = document.createElement("canvas").getContext("2d");
  brush.fillStyle = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const hex = brush.fillStyle;
  const part = (at) => {
    const c = parseInt(hex.slice(at, at + 2), 16) / 255;
    return Number((c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4).toFixed(3));
  };
  return `${part(1)},${part(3)},${part(5)}`;
}

// A box is filled with its own colour, thin enough to read what lies in it.
const fillOf = (colour) => `${(colour ?? "0.01,0.01,0.01").split(",").slice(0, 3).join(",")},0.15`;

async function tintDrawn(name) {
  const lines = [];
  for (const id of chosenDrawn()) {
    const node = state.layout.nodes.get(id);
    const colour = name ? linear(name) : undefined;
    if (colour) lines.push(`layout set ${id}.colour ${colour}`);
    else if (node.sets.has("colour")) lines.push(`layout unset ${id}.colour`);
    if (node.sets.has("fill")) lines.push(`layout set ${id}.fill ${fillOf(colour)}`);
  }
  if (lines.length && (await act(lines))) drawNotes();
}

async function fillDrawn() {
  const rects = chosenDrawn().filter((id) => state.layout.nodes.get(id).kind === "draw.rect");
  const bare = rects.filter((id) => !state.layout.nodes.get(id).sets.has("fill"));
  const lines = bare.length
    ? bare.map((id) => `layout set ${id}.fill ${fillOf(state.layout.nodes.get(id).sets.get("colour"))}`)
    : rects.map((id) => `layout unset ${id}.fill`);
  if (lines.length && (await act(lines))) drawNotes();
}

// Bring what is chosen over every other drawing, or put it under them all,
// in the order it has now.
async function stack(front) {
  const height = (id) => drawnNumber(state.layout.nodes.get(id), "z", 0);
  const ids = chosenDrawn().sort((a, b) => height(a) - height(b) || (a < b ? -1 : 1));
  const rest = [...state.layout.nodes].filter(([id, node]) => node.kind.startsWith("draw.") && !ids.includes(id)).map(([id]) => height(id));
  if (!ids.length || !rest.length) return;
  const from = front ? Math.max(...rest) + 1 : Math.min(...rest) - ids.length;
  const lines = ids.map((id, i) => `layout set ${id}.z ${from + i}`).filter((line, i) => height(ids[i]) !== from + i);
  if (lines.length && (await act(lines))) drawNotes();
}

function choose(chosen) {
  if (state.group.size) say("");
  state.group.clear();
  state.chosen = chosen;
  marks();
}

// Several things are chosen together: with Shift, or with a frame drawn
// over them. The one that was chosen alone joins them.
function group(keys) {
  state.chosen = null;
  state.group = new Set(keys);
  marks();
  const n = state.group.size;
  say(n ? `${n} chosen: drag one or press the arrows to move them, Delete removes them, Esc lets go.` : "");
}

function pick(key) {
  const { node, drawn } = state.chosen ?? {};
  const keys = new Set(state.group);
  if (node) keys.add(`node:${node}`);
  if (drawn) keys.add(`drawn:${drawn}`);
  if (!keys.delete(key)) keys.add(key);
  // What was let go may hold the keyboard still: it gives it up, or the
  // next time the paper is drawn it would be chosen again, alone.
  const held = document.activeElement;
  const own = held?.closest?.(".node")?.dataset.id ?? held?.dataset?.drawn;
  if (own && !keys.has(`node:${own}`) && !keys.has(`drawn:${own}`)) held.blur();
  group(keys);
}

// Where everything in the group is, for a move to count from.
function groupPlaces(keys = state.group) {
  const from = new Map();
  for (const key of keys) {
    const id = key.slice(key.indexOf(":") + 1);
    const at = key.startsWith("node:") ? (state.patch.nodes.has(id) ? { ...place(id) } : null) : whereDrawn(id);
    if (at) from.set(key, at);
  }
  return from;
}

// Write down where a group was moved to, as one step that one undo takes back.
async function shiftNow(dx, dy, from, keys) {
  from ??= groupPlaces(keys);
  if (!from.size) return;
  const lines = [];
  // As with one node: what the page laid out is written down first.
  if ([...from.keys()].some((key) => key.startsWith("node:"))) {
    for (const other of state.patch.nodes.keys()) {
      if (from.has(`node:${other}`) || hasPlace(other)) continue;
      const at = place(other);
      lines.push(`layout node ${other} place x=${Math.round(at.x)} y=${Math.round(at.y)}`);
    }
  }
  for (const [key, began] of from) {
    const id = key.slice(key.indexOf(":") + 1);
    if (!key.startsWith("node:")) lines.push(...putLines(id, began, dx, dy));
    else if (state.patch.nodes.has(id)) {
      const [x, y] = [Math.round(began.x + dx), Math.round(began.y + dy)];
      if (hasPlace(id)) lines.push(`layout set ${id}.x ${x}`, `layout set ${id}.y ${y}`);
      else lines.push(`layout node ${id} place x=${x} y=${y}`);
    }
  }
  const shift = { dx, dy, from };
  state.shift = shift;
  if (lines.length) await act(lines);
  // A hand may have taken the group again meanwhile: its move stays.
  if (state.shift === shift) state.shift = null;
  draw();
}

// Put a node at a place. The first time a node is moved, every node that
// was laid out by the page gets its place written down too, so the paper
// stays as it is seen.
async function moveTo(id, x, y) {
  const lines = [];
  for (const other of state.patch.nodes.keys()) {
    if (other === id || hasPlace(other)) continue;
    const at = place(other);
    lines.push(`layout node ${other} place x=${Math.round(at.x)} y=${Math.round(at.y)}`);
  }
  if (hasPlace(id)) lines.push(`layout set ${id}.x ${Math.round(x)}`, `layout set ${id}.y ${Math.round(y)}`);
  else lines.push(`layout node ${id} place x=${Math.round(x)} y=${Math.round(y)}`);
  state.held = { id, x, y };
  await act(lines);
  state.held = null;
  draw();
}

// ---- Editing what the layout draws ---------------------------------------------

const drawnNumber = (node, key, otherwise) => {
  const n = Number(node.sets.get(key) ?? otherwise);
  return Number.isNaN(n) ? otherwise : n;
};

// The drawing under a point of the window, and whether the point is on the
// corner that sizes a box. A box is held by its edge and its label only, so
// that the paper inside it can still be pressed.
function drawnAt(event) {
  // The pointer may be held by the paper, so the point is asked, not the event.
  const under = document.elementFromPoint(event.clientX, event.clientY);
  const own = under?.closest?.("[data-drawn]");
  if (own) return { id: own.dataset.drawn, size: false };
  if (under !== paper && under !== world) return null;
  const p = toWorld(event.clientX, event.clientY);
  const near = 8 / state.view.zoom;
  const found = [...notes.children].reverse().find((el) => {
    if (!el.classList.contains("box")) return false;
    const [x, y, w, h] = [el.offsetLeft, el.offsetTop, el.offsetWidth, el.offsetHeight];
    const within = (by) => p.x >= x - by && p.x <= x + w + by && p.y >= y - by && p.y <= y + h + by;
    const label = el.firstElementChild?.getBoundingClientRect();
    const onLabel = label && event.clientX >= label.left && event.clientX <= label.right && event.clientY >= label.top && event.clientY <= label.bottom;
    return onLabel || (within(near) && !within(-near));
  });
  if (!found) return null;
  const corner = Math.hypot(p.x - found.offsetLeft - found.offsetWidth, p.y - found.offsetTop - found.offsetHeight);
  return { id: found.dataset.drawn, size: corner < 2 * near };
}

// Where a drawing is written to be, for a hand to count from.
function whereDrawn(id) {
  const node = state.layout.nodes.get(id);
  if (!node) return null;
  return { x: drawnNumber(node, "x", 0), y: drawnNumber(node, "y", 0), x2: drawnNumber(node, "x2", 100), y2: drawnNumber(node, "y2", 0) };
}

// Moves are written one after another, so that a second step starts where
// the first one ended.
let putting = Promise.resolve();
const putDrawn = (lift) => (putting = putting.then(() => putNow(lift)));

// The lines that move a drawing from where it began.
function putLines(id, from, dx, dy) {
  const node = state.layout.nodes.get(id);
  if (!node) return [];
  const lines = [];
  const set = (key, value) => lines.push(`layout set ${id}.${key} ${Math.round(value)}`);
  // An end follows what it names only while that is there, as it is drawn.
  const there = (item) => state.made.has(item) || state.layout.nodes.has(item);
  const follows = (end) => node.kind === "draw.arrow" && there(unquote(node.sets.get(end) ?? ""));
  if (!follows("from")) {
    set("x", from.x + dx);
    set("y", from.y + dy);
  }
  if (node.kind === "draw.arrow" && !follows("to")) {
    set("x2", from.x2 + dx);
    set("y2", from.y2 + dy);
  }
  return lines;
}

// Write down where the hand left a drawing.
async function putNow(lift) {
  const node = state.layout.nodes.get(lift.id);
  if (!node) return;
  if (lift.w === undefined) lift.from ??= whereDrawn(lift.id);
  let lines = [];
  if (lift.w !== undefined) {
    lines = [`layout set ${lift.id}.w ${Math.round(lift.w)}`, `layout set ${lift.id}.h ${Math.round(lift.h)}`];
  } else {
    lines = putLines(lift.id, lift.from, lift.dx, lift.dy);
    if (!lines.length) say("This arrow follows what it points at: move one of those.");
  }
  state.lift = lift;
  if (lines.length) await act(lines);
  state.lift = null;
  drawNotes();
}

// A name that no node and no drawing has yet.
function freeId(base) {
  const taken = (id) => state.patch.nodes.has(id) || state.layout.nodes.has(id);
  let id = base;
  for (let n = 2; taken(id); n++) id = `${base}${n}`;
  return id;
}

// ---- Copies -------------------------------------------------------------------

// Something is being moved and is not written down yet: a copy taken now
// would have some things where they are shown and others where they were.
const carried = () => Boolean(drag || state.shift || state.lift);
let clip = null; // what was copied: nodes, the wires into them and drawings
const claimed = new Set(); // names given to copies that have not arrived yet

// What is chosen, as it is now, for a copy to be made of.
function taken() {
  const keys = new Set(state.group);
  if (state.chosen?.node) keys.add(`node:${state.chosen.node}`);
  if (state.chosen?.drawn) keys.add(`drawn:${state.chosen.drawn}`);
  const nodes = [];
  const drawn = [];
  const spots = [];
  for (const key of keys) {
    const id = key.slice(key.indexOf(":") + 1);
    const from = key.startsWith("node:") ? state.patch.nodes.get(id) : state.layout.nodes.get(id);
    if (!from) continue;
    const copy = { id, kind: from.kind, sets: [...from.sets] };
    if (key.startsWith("node:")) {
      nodes.push({ ...copy, at: { ...place(id) } });
      spots.push(nodes.at(-1).at);
      continue;
    }
    // A place that is left out stands at its default; it is written down, so
    // that the copy is moved from there and not left on the original.
    const places = { x: 0, y: 0, ...(from.kind === "draw.arrow" ? { x2: 100, y2: 0 } : {}) };
    for (const [name, value] of Object.entries(places)) if (!from.sets.has(name)) copy.sets.push([name, String(value)]);
    drawn.push(copy);
    // Where it is seen to begin: an end of an arrow that follows a thing is
    // drawn at that thing, and ink runs from its first point.
    const sets = new Map(copy.sets);
    const x = Number(sets.get("x"));
    const y = Number(sets.get("y"));
    if (from.kind === "draw.arrow") {
      // An end follows only a thing that is there; a name of nothing leaves it free.
      const follows = (end) => sets.has(end) && (state.made.has(unquote(sets.get(end))) || state.layout.nodes.has(unquote(sets.get(end))));
      if (!follows("from")) spots.push({ x, y });
      if (!follows("to")) spots.push({ x: Number(sets.get("x2")), y: Number(sets.get("y2")) });
    } else if (from.kind === "draw.ink") {
      const points = unquote(sets.get("points") ?? "").split(/\s+/).filter(Boolean).map((point) => point.split(",").map(Number));
      for (const [px, py] of [[0, 0], ...points]) if (!Number.isNaN(px) && !Number.isNaN(py)) spots.push({ x: x + px, y: y + py });
    } else spots.push({ x, y });
  }
  const ids = new Set(nodes.map((node) => node.id));
  // A wire into a copied node is copied with it, wherever it comes from.
  const wires = state.patch.wires.filter((wire) => ids.has(split(wire.to)[0])).map((wire) => ({ ...wire }));
  // The top left corner of all of it, for a paste to count from.
  const corner = spots.length ? { x: Math.min(...spots.map((spot) => spot.x)), y: Math.min(...spots.map((spot) => spot.y)) } : { x: 0, y: 0 };
  return nodes.length || drawn.length ? { nodes, drawn, wires, corner } : null;
}

// Make what was copied again, moved by a step, as one edit; the copies are
// chosen, so that they can be moved at once.
async function again(from, dx, dy) {
  if (!from) return;
  const names = new Map();
  // Names of copies that are on their way are taken too, so that a second
  // copy made before the first has arrived gets names of its own.
  const used = claimed;
  const mine = [];
  const name = (id) => {
    let made = freeId(id.replace(/\d+$/, "") || id);
    for (let n = 2; used.has(made); n++) made = freeId(`${id.replace(/\d+$/, "") || id}${n}`);
    used.add(made);
    mine.push(made);
    names.set(id, made);
    return made;
  };
  const lines = [];
  for (const node of from.nodes) {
    const id = name(node.id);
    lines.push(`node ${id} ${node.kind}${node.sets.map(([key, value]) => ` ${key}=${value}`).join("")}`);
    lines.push(`layout node ${id} place x=${Math.round(node.at.x + dx)} y=${Math.round(node.at.y + dy)}`);
  }
  for (const item of from.drawn) name(item.id);
  for (const item of from.drawn) {
    const sets = item.sets.map(([key, value]) => {
      if (["x", "y", "x2", "y2"].includes(key)) return [key, Math.round(Number(value) + (key.startsWith("x") ? dx : dy))];
      // An arrow between two copies joins the copies.
      if (key === "from" || key === "to") return [key, quote(names.get(unquote(value)) ?? unquote(value))];
      return [key, value];
    });
    lines.push(`layout node ${names.get(item.id)} ${item.kind}${sets.map(([key, value]) => ` ${key}=${value}`).join("")}`);
  }
  for (const wire of from.wires) {
    const [source, output] = split(wire.from);
    const [target, input] = split(wire.to);
    // The other end may be gone since the copy was taken.
    if (!names.has(source) && !state.patch.nodes.has(source)) continue;
    lines.push(`wire ${names.get(source) ?? source}.${output} -> ${names.get(target)}.${input}`);
  }
  const done = await act(lines);
  for (const made of mine) claimed.delete(made);
  if (!done) return;
  draw();
  document.activeElement?.blur?.();
  group([...from.nodes.map((node) => `node:${names.get(node.id)}`), ...from.drawn.map((item) => `drawn:${names.get(item.id)}`)]);
}

// ---- The pen: an arrow or a line of ink drawn by hand ---------------------------

let sketch = null; // the line that follows the pen until it is lifted

function pen(what) {
  // A line that is being drawn is let go with the pen.
  if (drag?.kind === "pen") {
    drag = null;
    sketch?.remove();
  }
  state.pen = state.pen === what ? null : what;
  document.body.classList.toggle("pen", Boolean(state.pen));
  byId("arrow").setAttribute("aria-pressed", String(state.pen === "arrow"));
  byId("ink").setAttribute("aria-pressed", String(state.pen === "ink"));
  if (state.pen === "arrow") say("Draw an arrow: drag from one thing to another, or across the paper. Esc puts the pen down.");
  else if (state.pen === "ink") say("Draw with ink: drag on the paper. Esc puts the pen down.");
  else say("");
}

// The node, note or box under a point, for an arrow to follow.
function itemAt(x, y) {
  const under = document.elementFromPoint(x, y);
  const node = under?.closest?.(".node")?.dataset.id;
  if (node) return node;
  const note = under?.closest?.(".note")?.dataset.drawn;
  if (note) return note;
  const p = toWorld(x, y);
  const inside = (el) => p.x >= el.offsetLeft && p.x <= el.offsetLeft + el.offsetWidth && p.y >= el.offsetTop && p.y <= el.offsetTop + el.offsetHeight;
  return [...notes.querySelectorAll(".box")].reverse().find(inside)?.dataset.drawn ?? null;
}

function trace(done) {
  sketch ??= document.createElementNS(SVG, "svg");
  sketch.setAttribute("class", "stroke wet");
  const line = document.createElementNS(SVG, "polyline");
  const ends = done.pen === "arrow" ? [done.points[0], done.points.at(-1)] : done.points;
  line.setAttribute("points", ends.map((p) => `${p.x},${p.y}`).join(" "));
  sketch.replaceChildren(line);
  if (!sketch.isConnected) world.append(sketch);
}

// Write down what the pen drew.
async function inked(done, x, y) {
  sketch?.remove();
  const first = done.points[0];
  const last = done.points.at(-1);
  let id;
  let line;
  if (done.pen === "arrow") {
    const to = itemAt(x, y);
    const far = Math.hypot(last.x - first.x, last.y - first.y) >= 12;
    // An arrow goes somewhere: to another thing, or some way over the paper.
    if (!(done.from && to && done.from !== to) && !far) return;
    id = freeId("arrow");
    const end = (name, item) => (item ? ` ${name}=${quote(item)}` : "");
    line = `layout node ${id} draw.arrow x=${Math.round(first.x)} y=${Math.round(first.y)} x2=${Math.round(last.x)} y2=${Math.round(last.y)}${end("from", done.from)}${end("to", to === done.from ? null : to)}`;
  } else {
    if (done.points.length < 2) return;
    id = freeId("ink");
    const points = done.points.map((p) => `${Math.round(p.x - first.x)},${Math.round(p.y - first.y)}`).join(" ");
    line = `layout node ${id} draw.ink x=${Math.round(first.x)} y=${Math.round(first.y)} points=${quote(points)}`;
  }
  if (!(await act([line]))) return;
  drawNotes();
  choose({ drawn: id });
}

async function addDrawn(kind, at) {
  const id = freeId(kind === "draw.text" ? "note" : "box");
  const [x, y] = [Math.round(at.x), Math.round(at.y)];
  const line = kind === "draw.text" ? `layout node ${id} draw.text x=${x} y=${y} size=20 text="note"` : `layout node ${id} draw.rect x=${x - 130} y=${y - 90} w=260 h=180 round=12`;
  if (!(await act([line]))) return;
  drawNotes();
  choose({ drawn: id });
  if (kind === "draw.text") write(id);
  else notes.querySelector(`[data-drawn="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
}

// Write the text of a note, a box or an arrow where it is drawn.
function write(id) {
  const node = state.layout.nodes.get(id);
  const drawn = notes.querySelector(`[data-drawn="${CSS.escape(id)}"]`);
  if (!node || !drawn || node.kind === "draw.ink" || state.writing) return;
  const had = unquote(node.sets.get("text") ?? "");
  const box = drawn.getBoundingClientRect();
  // An arrow is written at its middle, where its text is drawn.
  const line = drawn.matches("svg") ? drawn.querySelector(".hit").getBBox() : null;
  const at = line ? { x: line.x + line.width / 2 - 100, y: line.y + line.height / 2 - 34 } : toWorld(box.left, box.top);
  const field = make("textarea", "writing");
  field.value = had;
  field.setAttribute("aria-label", `the text of ${id}`);
  const note = node.kind === "draw.text";
  Object.assign(field.style, {
    left: `${at.x + (note ? -6 : 4)}px`,
    top: `${at.y + (note ? -4 : 2)}px`,
    width: `${Math.max(200, note ? drawn.offsetWidth + 40 : line ? 0 : box.width / state.view.zoom - 12)}px`,
    fontSize: `${note ? drawnNumber(node, "size", 16) : 20}px`,
  });
  state.writing = id;
  drawNotes();
  world.append(field);
  field.focus();
  field.select();
  let done = false;
  // After Enter or Esc the drawing is chosen again; after a press somewhere
  // else, what was pressed keeps the keyboard.
  const end = async (keep, back) => {
    if (done) return;
    done = true;
    state.writing = null;
    field.remove();
    const now = field.value.trim();
    // A note with no text is nothing to see: it goes.
    if (keep && note && !now) await act([`layout del ${id}`]);
    else if (keep && now !== had) await act([now ? `layout set ${id}.text ${quote(now)}` : `layout unset ${id}.text`]);
    drawNotes();
    if (back) notes.querySelector(`[data-drawn="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
  };
  field.addEventListener("blur", () => end(true, false));
  field.addEventListener("keydown", (event) => {
    event.stopPropagation();
    if (event.key === "Escape") end(false, true);
    else if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      end(true, true);
    }
  });
}

function remove() {
  if (state.group.size) {
    const lines = [];
    for (const key of state.group) {
      const id = key.slice(key.indexOf(":") + 1);
      if (!key.startsWith("node:")) lines.push(`layout del ${id}`);
      else lines.push(`del ${id}`, ...(hasPlace(id) ? [`layout del ${id}`] : []));
    }
    act(lines);
    return choose(null);
  }
  const { node, wire, drawn } = state.chosen ?? {};
  if (drawn) act([`layout del ${drawn}`]);
  if (wire) act([`unwire ${wire}`]);
  if (node) act([`del ${node}`, ...(hasPlace(node) ? [`layout del ${node}`] : [])]);
  choose(null);
}

function join(a, b) {
  if (a.side === b.side) return say("A wire goes from an output to an input.", "refused");
  const [from, to] = a.side === "out" ? [a, b] : [b, a];
  const input = `${to.node}.${to.port}`;
  act([...(isWired(input) ? [`unwire ${input}`] : []), `wire ${from.node}.${from.port} -> ${input}`]);
}

function hang(dot, x, y) {
  const { side, node, port } = dot.dataset;
  const at = portAt(node, side, port);
  state.wiring = { side, node, port, carry: at.carry, ...toWorld(x, y) };
  document.body.classList.add("wiring");
  dot.classList.add("from");
  for (const other of world.querySelectorAll(".port")) {
    const fits = other.dataset.side !== side && other.dataset.node !== node && other.classList.contains(at.carry);
    other.classList.toggle("can", fits);
  }
  say(`A wire from ${node}.${port}: choose the ${side === "out" ? "input" : "output"} it goes to. Esc lets go.`);
  drawWires();
}

function letGo() {
  if (!state.wiring) return;
  state.wiring = null;
  document.body.classList.remove("wiring");
  for (const dot of world.querySelectorAll(".port.from, .port.can")) dot.classList.remove("from", "can");
  say("");
  drawWires();
}

function finish(dot) {
  const from = state.wiring;
  const to = dot?.dataset;
  letGo();
  if (to && !(to.node === from.node && to.port === from.port && to.side === from.side)) join(from, to);
}

// A value that was typed.
async function commit(field) {
  const { node, port } = field.dataset;
  const spec = state.made.get(node)?.fields.get(port)?.port;
  const had = state.patch.nodes.get(node)?.sets.get(port);
  const typed = field.value.trim();
  if (!spec) return;
  // A text field holds the text itself, quotation marks and all.
  const now = field.value === "" || (typed === "" && spec.type !== "text") ? undefined : spec.type === "text" ? quote(field.value) : typed;
  if (now === had) return;
  const done = await act([now === undefined ? `unset ${node}.${port}` : `set ${node}.${port} ${now}`]);
  field.classList.toggle("bad", !done);
  if (done && field !== document.activeElement) showFields(node);
}

// ---- The menu of kinds -------------------------------------------------------

let picked = 0;
let dropAt = { x: 0, y: 0 };

function list() {
  const wanted = find.value.trim().toLowerCase();
  const kinds = [...state.kinds.values()].filter((kind) => kind.id.toLowerCase().includes(wanted));
  kinds.sort((a, b) => a.id.localeCompare(b.id));
  found.replaceChildren();
  picked = clamp(picked, 0, Math.max(0, kinds.length - 1));
  kinds.forEach((kind, i) => {
    const item = make("li");
    item.id = `kind-${i}`;
    item.setAttribute("role", "option");
    item.setAttribute("aria-selected", String(i === picked));
    item.dataset.kind = kind.id;
    const names = (ports) => ports.map((port) => port.name).join(", ");
    const ports = [names(kind.in ?? []), names(kind.out ?? [])];
    item.append(make("b", "", kind.id), make("small", "", `${ports[0] || "nothing"} in, ${ports[1] || "nothing"} out`));
    found.append(item);
  });
  if (!kinds.length) found.append(make("li", "none", `No kind is called that. oj kinds lists them all.`));
  find.setAttribute("aria-activedescendant", kinds.length ? `kind-${picked}` : "");
  found.children[picked]?.scrollIntoView({ block: "nearest" });
}

function offer(x, y) {
  dropAt = toWorld(x, y);
  palette.hidden = false;
  palette.style.left = `${clamp(x, 8, innerWidth - 336)}px`;
  palette.style.top = `${clamp(y, 8, Math.max(8, innerHeight - 440))}px`;
  find.value = "";
  picked = 0;
  list();
  find.focus();
}

function shut() {
  if (palette.hidden) return;
  palette.hidden = true;
  paper.focus?.();
}

async function add(kind) {
  shut();
  const base = kind.split(".").pop().replace(/[^A-Za-z0-9_-]/g, "") || "node";
  const taken = (id) => state.patch.nodes.has(id) || state.layout.nodes.has(id);
  let id = base;
  for (let n = 2; taken(id); n++) id = `${base}${n}`;
  const at = { x: Math.round(dropAt.x - 95), y: Math.round(dropAt.y - 20) };
  if (await act([`node ${id} ${kind}`, `layout node ${id} place x=${at.x} y=${at.y}`])) {
    draw();
    choose({ node: id });
    state.made.get(id)?.el.focus({ preventScroll: true });
  }
}

// ---- The hand ----------------------------------------------------------------

let drag = null; // what the pointer is doing between down and up

paper.addEventListener("pointerdown", (event) => {
  if (event.button > 1) return;
  shut();
  const target = event.target;
  const dot = target.closest?.(".port");
  const field = target.closest?.(".field");
  const node = target.closest?.(".node");
  if (state.wiring && !dot) letGo();
  if (state.pen && event.button === 0 && !target.closest?.(".writing")) {
    event.preventDefault();
    document.activeElement?.blur?.();
    drag = { kind: "pen", pen: state.pen, x: event.clientX, y: event.clientY, points: [toWorld(event.clientX, event.clientY)], from: state.pen === "arrow" ? itemAt(event.clientX, event.clientY) : null, moved: false };
  } else if (dot) {
    event.preventDefault();
    if (state.wiring) return finish(dot);
    hang(dot, event.clientX, event.clientY);
    drag = { kind: "wire", dot, moved: false, x: event.clientX, y: event.clientY };
  } else if (field) {
    choose({ node: node.dataset.id });
    if (field === document.activeElement || !field.classList.contains("turns")) return;
    event.preventDefault();
    const { port } = state.made.get(field.dataset.node).fields.get(field.dataset.port);
    const now = Number(field.value === "" ? port.default : field.value);
    drag = { kind: "turn", field, port, x: event.clientX, share: toShare(port, Number.isNaN(now) ? port.min : now), moved: false, asked: [], last: 0 };
  } else if (node && event.shiftKey && event.button === 0) {
    pick(`node:${node.dataset.id}`);
    return;
  } else if (node && target.closest(".head") && event.button === 0) {
    if (state.group.has(`node:${node.dataset.id}`)) {
      drag = { kind: "group", x: event.clientX, y: event.clientY, from: groupPlaces(), moved: false };
    } else {
      choose({ node: node.dataset.id });
      const at = place(node.dataset.id);
      drag = { kind: "carry", id: node.dataset.id, x: event.clientX, y: event.clientY, from: at, moved: false };
    }
  } else if (node) {
    choose({ node: node.dataset.id });
    return;
  } else if (target.classList?.contains("hit") && target.dataset.to) {
    choose({ wire: target.dataset.to });
    return;
  } else if (target.closest?.(".writing")) {
    return;
  } else if (drawnAt(event) && event.button === 0) {
    const { id, size } = drawnAt(event);
    event.preventDefault();
    if (event.shiftKey) return pick(`drawn:${id}`);
    if (state.group.has(`drawn:${id}`)) {
      drag = { kind: "group", x: event.clientX, y: event.clientY, from: groupPlaces(), moved: false };
    } else {
      choose({ drawn: id });
      const el = notes.querySelector(`[data-drawn="${CSS.escape(id)}"]`);
      el.focus({ preventScroll: true });
      drag = { kind: "lift", id, size, from: whereDrawn(id), x: event.clientX, y: event.clientY, w: el.offsetWidth, h: el.offsetHeight, moved: false };
    }
  } else if (event.shiftKey && event.button === 0) {
    // A frame drawn over the paper chooses what it touches, on top of what
    // was chosen before.
    event.preventDefault();
    const { node: one, drawn } = state.chosen ?? {};
    const had = new Set(state.group);
    if (one) had.add(`node:${one}`);
    if (drawn) had.add(`drawn:${drawn}`);
    drag = { kind: "frame", x: event.clientX, y: event.clientY, had, moved: false };
  } else {
    choose(null);
    document.activeElement?.blur?.();
    drag = { kind: "pan", x: event.clientX, y: event.clientY, from: { ...state.view } };
    paper.classList.add("moving");
  }
  paper.setPointerCapture(event.pointerId);
});

// A number is turned with the pointer and typed after a click: the press
// itself must not put the caret in it.
paper.addEventListener("mousedown", (event) => {
  const field = event.target.closest?.(".field.turns");
  if (field && field !== document.activeElement) event.preventDefault();
  // Shift chooses one thing more: the keyboard stays where it is, and no
  // text is marked on the way.
  if (event.shiftKey && !event.target.closest?.(".field, .writing, .port")) event.preventDefault();
});

// What a frame over the paper touches. A box is taken when all of it is
// inside, since a box is drawn around other things.
function framed(done, x, y) {
  const [left, right] = [Math.min(done.x, x), Math.max(done.x, x)];
  const [top, bottom] = [Math.min(done.y, y), Math.max(done.y, y)];
  frame ??= make("div", "frame");
  Object.assign(frame.style, { left: `${left}px`, top: `${top}px`, width: `${right - left}px`, height: `${bottom - top}px` });
  if (!frame.isConnected) document.body.append(frame);
  const keys = new Set(done.had);
  const touched = (el, whole) => {
    const box = el.getBoundingClientRect();
    if (whole) return box.left >= left && box.right <= right && box.top >= top && box.bottom <= bottom;
    return box.left <= right && box.right >= left && box.top <= bottom && box.bottom >= top;
  };
  for (const [id, made] of state.made) if (touched(made.el, false)) keys.add(`node:${id}`);
  for (const drawn of notes.children) {
    const el = drawn.matches("svg") ? drawn.querySelector(".hit") : drawn;
    if (el && touched(el, drawn.classList.contains("box"))) keys.add(`drawn:${drawn.dataset.drawn}`);
  }
  return keys;
}
let frame = null; // the frame that is drawn while several things are chosen

function turn(event, last) {
  const { field, port } = drag;
  const span = event.shiftKey ? 1200 : 240;
  const value = fromShare(port, drag.share + (event.clientX - drag.x) / span);
  field.value = String(value);
  fill(field, port, field.value);
  const now = performance.now();
  if (!last && now - drag.last < 33) return;
  drag.last = now;
  drag.asked.push(ask(`set ${field.dataset.node}.${field.dataset.port} ${value}`));
}

addEventListener("pointermove", (event) => {
  state.pointer = { x: event.clientX, y: event.clientY };
  if (state.wiring) {
    Object.assign(state.wiring, toWorld(event.clientX, event.clientY));
    drawWires();
  }
  if (!drag) return;
  const dx = event.clientX - drag.x;
  const dy = (event.clientY ?? 0) - (drag.y ?? 0);
  if (!drag.moved && Math.hypot(dx, drag.kind === "turn" ? 0 : dy) < 4) return;
  drag.moved = true;
  if (drag.kind === "pan") {
    state.view = { ...drag.from, x: drag.from.x + dx, y: drag.from.y + dy };
    view();
  } else if (drag.kind === "carry") {
    state.held = { id: drag.id, x: drag.from.x + dx / state.view.zoom, y: drag.from.y + dy / state.view.zoom };
    const made = state.made.get(drag.id);
    made.el.classList.add("carried");
    made.el.style.left = `${state.held.x}px`;
    made.el.style.top = `${state.held.y}px`;
    drawWires();
    drawNotes();
  } else if (drag.kind === "group") {
    state.shift = { dx: dx / state.view.zoom, dy: dy / state.view.zoom, from: drag.from };
    lay();
    drawWires();
    drawNotes();
  } else if (drag.kind === "frame") {
    const keys = framed(drag, event.clientX, event.clientY);
    if (keys.size !== state.group.size || [...keys].some((key) => !state.group.has(key))) group(keys);
  } else if (drag.kind === "pen") {
    const at = toWorld(event.clientX, event.clientY);
    const last = drag.points.at(-1);
    // An arrow is its two ends. Ink keeps a point every few steps of the
    // hand, and not without end.
    if (drag.pen === "arrow") drag.points = [drag.points[0], at];
    else if (Math.hypot(at.x - last.x, at.y - last.y) >= 4 / state.view.zoom && drag.points.length < 400) drag.points.push(at);
    trace(drag);
  } else if (drag.kind === "lift") {
    const [by, down] = [dx / state.view.zoom, dy / state.view.zoom];
    state.lift = drag.size ? { id: drag.id, w: Math.max(40, drag.w + by), h: Math.max(40, drag.h + down) } : { id: drag.id, from: drag.from, dx: by, dy: down };
    drawNotes();
  } else if (drag.kind === "turn") turn(event, false);
});

addEventListener("pointerup", (event) => {
  const done = drag;
  drag = null;
  paper.classList.remove("moving");
  if (!done) return;
  if (done.kind === "carry") {
    state.made.get(done.id)?.el.classList.remove("carried");
    if (done.moved && state.held) moveTo(done.id, state.held.x, state.held.y);
    else state.made.get(done.id)?.el.focus({ preventScroll: true });
  } else if (done.kind === "group") {
    const shift = state.shift;
    if (done.moved && shift) putting = putting.then(() => shiftNow(shift.dx, shift.dy, shift.from));
  } else if (done.kind === "frame") {
    frame?.remove();
  } else if (done.kind === "pen") {
    if (done.pen === "arrow") done.points = [done.points[0], toWorld(event.clientX, event.clientY)];
    inked(done, event.clientX, event.clientY);
  } else if (done.kind === "lift") {
    if (done.moved && state.lift) putDrawn(state.lift);
    else notes.querySelector(`[data-drawn="${CSS.escape(done.id)}"]`)?.focus({ preventScroll: true });
  } else if (done.kind === "wire") {
    const over = document.elementFromPoint(event.clientX, event.clientY)?.closest?.(".port");
    // A press and release on one port leaves the wire hanging, for a
    // second press on the port it goes to.
    if (done.moved || (over && over !== done.dot)) finish(over);
  } else if (done.kind === "turn") {
    if (!done.moved) {
      done.field.focus();
      done.field.select();
      return;
    }
    drag = done;
    turn(event, true);
    drag = null;
    // The whole turn is undone in one step, back to where it began.
    Promise.all(done.asked).then((answers) => {
      const first = answers.find((answer) => answer.ok);
      const undo = first?.lines.filter((line) => line.head === "undo").map((line) => line.rest);
      if (undo?.length) {
        state.undo.push(undo);
        state.redo = [];
      }
      const refused = answers.find((answer) => !answer.ok && !answer.gone);
      if (refused) tell("refused", reasons(refused));
      buttons();
      showFields(done.field.dataset.node);
    });
  }
});

addEventListener("pointercancel", () => {
  if (drag?.kind === "carry" || drag?.kind === "lift" || drag?.kind === "group") {
    state.held = null;
    state.lift = null;
    state.shift = null;
    draw();
  }
  drag = null;
  frame?.remove();
  sketch?.remove();
  letGo();
});

paper.addEventListener(
  "wheel",
  (event) => {
    event.preventDefault();
    if (event.ctrlKey || event.metaKey) zoomAt(event.clientX, event.clientY, Math.exp(-event.deltaY * 0.01));
    else {
      state.view.x -= event.deltaX;
      state.view.y -= event.deltaY;
      view();
    }
  },
  { passive: false },
);

paper.addEventListener("dblclick", (event) => {
  const drawn = drawnAt(event);
  if (drawn) write(drawn.id);
  else if (event.target === paper || event.target === world) offer(event.clientX, event.clientY);
});

// A port that is pressed with the keyboard: the wire hangs from it, and the
// next port that is pressed takes it.
world.addEventListener("click", (event) => {
  const dot = event.target.closest?.(".port");
  if (!dot || event.detail !== 0) return;
  if (state.wiring) return finish(dot);
  const box = dot.getBoundingClientRect();
  hang(dot, box.left + 8, box.top + 8);
});

world.addEventListener("focusin", (event) => {
  const node = event.target.closest?.(".node");
  if (node && !isChosen("node", node.dataset.id)) choose({ node: node.dataset.id });
  const drawn = event.target.dataset?.drawn;
  if (drawn && !isChosen("drawn", drawn)) choose({ drawn });
});

world.addEventListener("change", (event) => {
  if (event.target.classList.contains("field")) commit(event.target);
});

world.addEventListener("input", (event) => {
  const field = event.target;
  if (!field.classList.contains("field")) return;
  field.classList.remove("bad");
  const spec = state.made.get(field.dataset.node)?.fields.get(field.dataset.port)?.port;
  if (spec) fill(field, spec, field.value.trim());
});

world.addEventListener("keydown", (event) => {
  const field = event.target.closest?.(".field");
  if (!field) return;
  const spec = state.made.get(field.dataset.node)?.fields.get(field.dataset.port)?.port;
  if (event.key === "Enter") field.blur();
  else if (event.key === "Escape") {
    event.stopPropagation();
    const set = state.patch.nodes.get(field.dataset.node)?.sets.get(field.dataset.port) ?? "";
    field.value = spec?.type === "number" ? set : unquote(set);
    field.blur();
    showFields(field.dataset.node);
  } else if ((event.key === "ArrowUp" || event.key === "ArrowDown") && spec && turns(spec)) {
    event.preventDefault();
    const now = Number(field.value === "" ? spec.default : field.value);
    const by = (event.key === "ArrowUp" ? 1 : -1) * (event.shiftKey ? 0.1 : 0.01);
    field.value = String(fromShare(spec, toShare(spec, Number.isNaN(now) ? spec.min : now) + by));
    fill(field, spec, field.value);
    commit(field);
  }
});

addEventListener("keydown", (event) => {
  const key = event.key;
  const typing = event.target.matches?.("input, textarea");
  if (key === "Escape") {
    if (!palette.hidden) return shut();
    if (state.wiring) return letGo();
    if (state.pen) return pen(state.pen);
    for (const open of document.querySelectorAll("details[open]")) open.open = false;
    return choose(null);
  }
  if ((event.ctrlKey || event.metaKey) && !typing) {
    const k = key.toLowerCase();
    if (k === "z" || k === "y") {
      event.preventDefault();
      const redo = k === "y" || event.shiftKey;
      step(redo ? state.redo : state.undo, redo ? state.undo : state.redo);
    } else if (k === "a") {
      event.preventDefault();
      const drawn = [...state.layout.nodes].filter(([, node]) => node.kind.startsWith("draw."));
      group([...[...state.patch.nodes.keys()].map((id) => `node:${id}`), ...drawn.map(([id]) => `drawn:${id}`)]);
    } else if (k === "d") {
      event.preventDefault();
      // Not in the middle of a move: what is carried is not written down yet.
      // A move that was let go is written first, so that the copy starts from it.
      if (!drag) putting.then(() => !carried() && again(taken(), 24, 24));
    } else if (k === "c" && !drag && !String(getSelection()) && taken()) {
      putting.then(() => {
        if (carried()) return;
        clip = taken() ?? clip;
        const count = clip.nodes.length + clip.drawn.length;
        say(`${count} copied: Ctrl+V makes ${count === 1 ? "it" : "them"} again where the pointer is.`);
      });
    } else if (k === "v" && clip) {
      event.preventDefault();
      // The copies come where the pointer is, by their top left corner.
      const at = toWorld(state.pointer.x, state.pointer.y);
      again(clip, at.x - clip.corner.x, at.y - clip.corner.y);
    }
    return;
  }
  if (typing || event.altKey) return;
  const node = state.chosen?.node;
  if (key === "n" || key === "N") {
    event.preventDefault();
    offer(state.pointer.x, state.pointer.y);
  } else if (key === "t" || key === "T" || key === "b" || key === "B") {
    event.preventDefault();
    addDrawn(key.toLowerCase() === "t" ? "draw.text" : "draw.rect", toWorld(state.pointer.x, state.pointer.y));
  } else if (key === "a" || key === "A") pen("arrow");
  else if (key === "i" || key === "I") pen("ink");
  else if (key === "f" || key === "F") fit();
  else if (key === "]" || key === "[") stack(key === "]");
  else if (key === "+" || key === "=") zoomAt(innerWidth / 2, innerHeight / 2, 1.2);
  else if (key === "-") zoomAt(innerWidth / 2, innerHeight / 2, 1 / 1.2);
  else if (key === "Delete" || key === "Backspace") {
    if (state.chosen || state.group.size) event.preventDefault();
    remove();
  } else if (key.startsWith("Arrow") && state.group.size && !event.target.closest?.("#tools, #foot")) {
    event.preventDefault();
    const by = event.shiftKey ? 40 : 8;
    const to = { ArrowLeft: [-by, 0], ArrowRight: [by, 0], ArrowUp: [0, -by], ArrowDown: [0, by] }[key];
    // The step is for what is chosen now, whatever is chosen when its turn comes.
    const keys = [...state.group];
    putting = putting.then(() => shiftNow(to[0], to[1], undefined, keys));
  } else if (key.startsWith("Arrow") && node && !event.target.closest?.("#tools, #foot")) {
    event.preventDefault();
    const by = event.shiftKey ? 40 : 8;
    const at = place(node);
    const to = { ArrowLeft: [-by, 0], ArrowRight: [by, 0], ArrowUp: [0, -by], ArrowDown: [0, by] }[key];
    moveTo(node, at.x + to[0], at.y + to[1]);
  } else if (key.startsWith("Arrow") && state.chosen?.drawn && !event.target.closest?.("#tools, #foot")) {
    event.preventDefault();
    const by = event.shiftKey ? 40 : 8;
    const to = { ArrowLeft: [-by, 0], ArrowRight: [by, 0], ArrowUp: [0, -by], ArrowDown: [0, by] }[key];
    putDrawn({ id: state.chosen.drawn, dx: to[0], dy: to[1] });
  } else if (key === "Enter" && event.target.dataset?.drawn) {
    event.preventDefault();
    write(event.target.dataset.drawn);
  } else if (key === "Enter" && event.target.classList?.contains("node")) {
    state.made.get(event.target.dataset.id)?.fields.values().next().value?.field.focus();
  }
});

find.addEventListener("input", () => {
  picked = 0;
  list();
});

find.addEventListener("keydown", (event) => {
  const count = found.querySelectorAll("[role=option]").length;
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    picked = (picked + (event.key === "ArrowDown" ? 1 : count - 1)) % Math.max(1, count);
    list();
  } else if (event.key === "Enter") {
    const kind = found.children[picked]?.dataset.kind;
    if (kind) add(kind);
  }
});

found.addEventListener("click", (event) => {
  const kind = event.target.closest("li")?.dataset.kind;
  if (kind) add(kind);
});

byId("add").addEventListener("click", (event) => {
  const box = event.currentTarget.getBoundingClientRect();
  offer(box.left, box.bottom + 10);
  dropAt = toWorld(innerWidth / 2, innerHeight / 2);
});
byId("note").addEventListener("click", () => addDrawn("draw.text", toWorld(innerWidth / 2, innerHeight / 2)));
byId("box").addEventListener("click", () => addDrawn("draw.rect", toWorld(innerWidth / 2, innerHeight / 2)));
byId("arrow").addEventListener("click", () => pen("arrow"));
byId("ink").addEventListener("click", () => pen("ink"));
byId("undo").addEventListener("click", () => step(state.undo, state.redo));
byId("redo").addEventListener("click", () => step(state.redo, state.undo));
byId("fit").addEventListener("click", fit);
for (const swatch of document.querySelectorAll("#look .swatch")) {
  if (swatch.dataset.colour) swatch.style.background = `var(${swatch.dataset.colour})`;
  swatch.addEventListener("click", () => tintDrawn(swatch.dataset.colour));
}
byId("filled").addEventListener("click", fillDrawn);
byId("front").addEventListener("click", () => stack(true));
byId("back").addEventListener("click", () => stack(false));

// ---- Playing ------------------------------------------------------------------

// The computer's keyboard is a piano while a keys.in node is chosen or Play
// is on. Two rows, as in a tracker: Z S X D C V ... from C3, and Q 2 W 3 E
// ... an octave up. Minus and Equal shift the octave. Keys are told by
// where they lie (event.code), so the piano is the same on every layout.
// Esc, a key with Ctrl, Alt or Meta, and anything typed into a field keep
// what they do; every other key that is not a piano key does too.
const PIANO = {
  KeyZ: 0, KeyS: 1, KeyX: 2, KeyD: 3, KeyC: 4, KeyV: 5, KeyG: 6, KeyB: 7, KeyH: 8, KeyN: 9, KeyJ: 10,
  KeyM: 11, Comma: 12, KeyL: 13, Period: 14, Semicolon: 15, Slash: 16,
  KeyQ: 12, Digit2: 13, KeyW: 14, Digit3: 15, KeyE: 16, KeyR: 17, Digit5: 18, KeyT: 19, Digit6: 20,
  KeyY: 21, Digit7: 22, KeyU: 23, KeyI: 24, Digit9: 25, KeyO: 26, Digit0: 27, KeyP: 28,
};
const playBar = byId("piano");
const playButton = byId("play");
const midiButton = byId("midi");
const played = {
  on: false, // Play was pressed
  octave: 3, // the lower row starts at C of this octave: C3 is key 48
  down: new Map(), // event.code -> { node, key } for each piano key held
  notes: new Map(), // "input channel key" -> { input, node, channel, key } for each MIDI key held
  lit: new Map(), // key -> how many hold it, for the keys drawn on the bar
  midi: null, // the browser's MIDI access, once it was asked for and given
  node: null, // the node the keys play
};

// ---- The transport -----------------------------------------------------------
// The patch's ctl.transport, played from a bar beside the tools: play and
// stop, its tempo, and the bar and beat, read from the outputs the canvas
// watches like any other.

const transportBar = byId("transport");
const roll = byId("roll");
const tempoField = byId("tempo");

function theTransport() {
  for (const [id, node] of state.patch.nodes) if (node.kind === "ctl.transport") return id;
  return null;
}

function transportValue(id, name) {
  return Number(state.values.get(`${id}.${name}`));
}

function showTransport() {
  const id = theTransport();
  transportBar.hidden = !id;
  if (!id) return;
  const rolling = transportValue(id, "playing") >= 0.5 || transportValue(id, "counting") >= 0.5;
  roll.textContent = rolling ? "Stop" : "Play";
  roll.setAttribute("aria-pressed", String(rolling));
  const bpm = transportValue(id, "bpm");
  if (document.activeElement !== tempoField && bpm > 0) tempoField.value = String(Math.round(bpm * 100) / 100);
  const bar = transportValue(id, "bar_number") || 1;
  const beat = transportValue(id, "beat_number") || 1;
  byId("where").textContent = `${bar}.${beat}`;
}

async function transport(words) {
  const id = theTransport();
  if (!id) return;
  const answer = await ask(`transport ${id} ${words}`);
  if (!answer.ok) say(`Refused: ${reasons(answer)}`, "refused");
}

roll.addEventListener("click", () => {
  const id = theTransport();
  // Stop goes back to where play started, as the transport's stop does.
  if (id) transport(transportValue(id, "playing") >= 0.5 || transportValue(id, "counting") >= 0.5 ? "stop" : "play");
});
// A tempo is an edit of the transport's bpm, undone like any other.
tempoField.addEventListener("change", () => {
  const id = theTransport();
  if (id && tempoField.value) act([`transport ${id} tempo ${tempoField.value}`]);
});

const sources = () => [...state.patch.nodes].filter(([, node]) => node.kind === "keys.in").map(([id]) => id).sort();

// The node the keys and the browser's MIDI play: the chosen keys.in node,
// or with Play or MIDI on, the first keys.in of the patch.
function target() {
  const chosen = state.chosen?.node;
  if (chosen && state.patch.nodes.get(chosen)?.kind === "keys.in") return chosen;
  return played.on || played.midi ? (sources()[0] ?? null) : null;
}

const keyboardPlays = () => {
  const chosen = state.chosen?.node;
  return played.on || (chosen !== undefined && state.patch.nodes.get(chosen)?.kind === "keys.in");
};

// Play a note. It is not an edit: it is not kept for undo, and the answer is
// an ok, or a refusal that is said in the foot.
function note(node, words) {
  if (socket?.readyState !== WebSocket.OPEN) return;
  waiting.push({ lines: [], done: (answer) => answer.ok || answer.gone || say(reasons(answer), "refused") });
  socket.send(`note ${node} ${words}`);
}

function light(key, by) {
  const now = Math.max(0, (played.lit.get(key) ?? 0) + by);
  if (now) played.lit.set(key, now);
  else played.lit.delete(key);
  for (const el of playBar.querySelectorAll(`[data-key="${key}"]`)) el.classList.toggle("down", now > 0);
}

// Let go of every piano key that is held: on blur, on leaving play, and
// when the node played changes. No note stays stuck.
function releaseAll() {
  for (const { node, key } of played.down.values()) {
    note(node, `off ${key}`);
    light(key, -1);
  }
  played.down.clear();
}

// Let go of the MIDI keys held, of one input or of all, each on the node it
// went down on: when the node played changes, MIDI is turned off or a
// device goes away. Its own note-off would reach the wrong node, or never come.
function releaseMidi(input) {
  for (const [id, held] of played.notes) {
    if (input !== undefined && held.input !== input) continue;
    played.notes.delete(id);
    note(held.node, `off ${held.key} channel=${held.channel + 1}`);
    light(held.key, -1);
  }
}

// Light only the keys this page holds on the node it plays: what other
// clients held on another node, or let go of together, is not shown.
function showOwnLights() {
  played.lit.clear();
  for (const { node, key } of played.down.values()) if (node === played.node) light(key, 1);
  for (const { node, key } of played.notes.values()) if (node === played.node) light(key, 1);
  for (const el of playBar.querySelectorAll("[data-key]")) el.classList.toggle("down", played.lit.has(Number(el.dataset.key)));
}

function showPlay() {
  const node = target();
  if (played.node && played.node !== node) {
    releaseAll();
    releaseMidi();
    played.node = node;
    showOwnLights();
  }
  played.node = node;
  playButton.setAttribute("aria-pressed", String(played.on));
  playBar.hidden = !(keyboardPlays() || played.midi);
  const lowest = 12 * (played.octave + 1);
  const keys = byId("piano-keys");
  if (keys.dataset.from !== String(lowest)) {
    keys.dataset.from = String(lowest);
    keys.replaceChildren();
    for (let key = lowest; key <= lowest + 28; key++) {
      const black = [1, 3, 6, 8, 10].includes(key % 12);
      const el = make("span", black ? "black" : "white");
      el.dataset.key = String(key);
      el.classList.toggle("down", played.lit.has(key));
      keys.append(el);
    }
  }
  const name = (key) => `${["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"][key % 12]}${Math.floor(key / 12) - 1}`;
  byId("piano-says").textContent = node
    ? `Playing ${node} from ${name(lowest)}. Minus and Equal move the octave, Esc stops.`
    : "Add a keys.in node to play the patch.";
  if (midiButton) {
    const inputs = played.midi ? [...played.midi.inputs.values()].length : 0;
    midiButton.setAttribute("aria-pressed", String(Boolean(played.midi)));
    midiButton.textContent = played.midi ? `MIDI: ${inputs} in` : "MIDI";
  }
}

addEventListener(
  "keydown",
  (event) => {
    if (event.target.matches?.("input, textarea") || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === "Escape" && (played.on || played.down.size || played.notes.size)) {
      releaseAll();
      releaseMidi();
      played.on = false;
      showPlay();
      return;
    }
    if (!keyboardPlays()) return;
    const node = target();
    if (!node) return;
    if (event.code === "Minus" || event.code === "Equal") {
      event.preventDefault();
      event.stopImmediatePropagation();
      played.octave = Math.min(8, Math.max(-1, played.octave + (event.code === "Minus" ? -1 : 1)));
      showPlay();
      return;
    }
    const step = PIANO[event.code];
    if (step === undefined) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.repeat || played.down.has(event.code)) return;
    const key = 12 * (played.octave + 1) + step;
    if (key > 127) return;
    played.down.set(event.code, { node, key });
    light(key, 1);
    note(node, `on ${key} 0.8`);
  },
  true,
);

addEventListener(
  "keyup",
  (event) => {
    const held = played.down.get(event.code);
    if (!held) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    played.down.delete(event.code);
    light(held.key, -1);
    // Two keys of the computer can play one pitch: it stops when neither
    // is down.
    const still = [...played.down.values()].some((h) => h.node === held.node && h.key === held.key);
    if (!still) note(held.node, `off ${held.key}`);
  },
  true,
);

addEventListener("blur", releaseAll);
document.addEventListener("visibilitychange", () => document.hidden && releaseAll());

playButton.addEventListener("click", () => {
  played.on = !played.on;
  if (!played.on) releaseAll();
  playButton.blur();
  showPlay();
});

// A MIDI device in the browser plays the same node: each message is sent as
// it came, and the engine reads it as a device's. A key that is down is kept
// with the node it went down on, and comes up there.
function hearMidi(input, event) {
  const bytes = [...event.data];
  if (!bytes.length || bytes.length > 3 || bytes[0] >= 0xf0) return;
  const kind = bytes[0] & 0xf0;
  if (![0x80, 0x90, 0xb0, 0xe0].includes(kind)) return;
  const channel = bytes[0] & 0x0f;
  const id = `${input} ${channel} ${bytes[1]}`;
  const held = played.notes.get(id);
  const words = `midi ${bytes.map((b) => b.toString(16).padStart(2, "0")).join(" ")}`;
  if (kind === 0x80 || (kind === 0x90 && bytes[2] === 0)) {
    // A key that went down before MIDI was on, or was let go already.
    if (!held) return;
    played.notes.delete(id);
    light(held.key, -1);
    return note(held.node, words);
  }
  const node = played.node;
  if (!node) return;
  if (kind === 0x90) {
    // Down again without coming up: it comes up first where it was.
    if (held) {
      played.notes.delete(id);
      note(held.node, `off ${held.key} channel=${channel + 1}`);
      light(held.key, -1);
    }
    played.notes.set(id, { input, node, channel, key: bytes[1] });
    light(bytes[1], 1);
  } else if (kind === 0xb0 && (bytes[1] === 120 || bytes[1] === 123)) {
    // Sound off and all notes off let go of the channel's keys: those on
    // another node are let go there.
    for (const [at, held] of played.notes) {
      if (held.input !== input || held.channel !== channel) continue;
      played.notes.delete(at);
      if (held.node !== node) note(held.node, `off ${held.key} channel=${channel + 1}`);
      light(held.key, -1);
    }
  }
  note(node, words);
}

function listenToMidi(change) {
  // A device that went away lets go of what it held.
  const port = change?.port;
  if (port?.type !== "output" && port?.state === "disconnected") releaseMidi(port.id);
  for (const input of played.midi.inputs.values()) input.onmidimessage = (event) => hearMidi(input.id, event);
  showPlay();
}

if (midiButton && navigator.requestMIDIAccess) {
  midiButton.hidden = false;
  midiButton.addEventListener("click", async () => {
    if (played.midi) {
      for (const input of played.midi.inputs.values()) input.onmidimessage = null;
      played.midi.onstatechange = null;
      played.midi = null;
      releaseMidi();
      return showPlay();
    }
    try {
      played.midi = await navigator.requestMIDIAccess();
      // A device plugged in later is heard too.
      played.midi.onstatechange = listenToMidi;
      listenToMidi();
      if (!target()) say("Add a keys.in node for the MIDI device to play.");
    } catch {
      say("The browser did not give this page its MIDI devices.", "refused");
    }
  });
}

addEventListener("resize", view);

view();
open();
