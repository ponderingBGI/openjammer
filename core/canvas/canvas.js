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
  values: new Map(), // "node.port" -> what the output holds
  watched: new Set(),
  view: { x: 0, y: 0, zoom: 1 },
  chosen: null, // { node } or { wire: its input }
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
      break;
    case "layout":
      apply(state.layout, rest);
      drawSoon();
      break;
    case "value": {
      const at = rest.indexOf(" ");
      state.values.set(rest.slice(0, at), rest.slice(at + 1));
      showValue(rest.slice(0, at));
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
  // The middle of anything an arrow may point at.
  const middle = (id) => {
    const made = state.made.get(id);
    if (made) {
      const at = place(id);
      return { x: at.x + made.el.offsetWidth / 2, y: at.y + made.el.offsetHeight / 2 };
    }
    const drawn = state.layout.nodes.get(id);
    if (!drawn) return null;
    const box = boxes.get(id);
    return { x: number(drawn, "x", 0) + (box?.offsetWidth ?? 0) / 2, y: number(drawn, "y", 0) + (box?.offsetHeight ?? 0) / 2 };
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
  notes.replaceChildren();
  for (const [id, node] of items) {
    const x = number(node, "x", 0);
    const y = number(node, "y", 0);
    const colour = tint(node.sets.get("colour"));
    if (node.kind === "draw.rect") {
      const box = make("div", "box");
      Object.assign(box.style, {
        left: `${x}px`,
        top: `${y}px`,
        width: `${number(node, "w", 200)}px`,
        height: `${number(node, "h", 120)}px`,
        borderWidth: `${number(node, "line", 1)}px`,
        borderColor: colour,
        borderRadius: `${number(node, "round", 0)}px`,
        background: tint(node.sets.get("fill")),
        color: colour,
      });
      if (text(node, "text")) box.append(make("span", "", text(node, "text")));
      notes.append(box);
      boxes.set(id, box);
    } else if (node.kind === "draw.text") {
      const note = make("div", "note", text(node, "text"));
      Object.assign(note.style, { left: `${x}px`, top: `${y}px`, fontSize: `${number(node, "size", 16)}px`, color: colour });
      if (number(node, "w", 0) > 0) note.style.width = `${number(node, "w", 0)}px`;
      notes.append(note);
      boxes.set(id, note);
    } else if (node.kind === "draw.arrow" || node.kind === "draw.ink") {
      const stroke = document.createElementNS(SVG, "svg");
      stroke.setAttribute("class", "stroke");
      notes.append(stroke);
      strokes.push({ node, stroke, x, y, colour });
    }
  }
  for (const { node, stroke, x, y, colour } of strokes) {
    if (node.kind === "draw.arrow") {
      const a = middle(text(node, "from")) ?? { x, y };
      const b = middle(text(node, "to")) ?? { x: number(node, "x2", 100), y: number(node, "y2", 0) };
      const line = number(node, "line", 1);
      const turn = Math.atan2(b.y - a.y, b.x - a.x);
      const barb = (by) => `${b.x - Math.cos(turn + by) * (8 + line * 3)} ${b.y - Math.sin(turn + by) * (8 + line * 3)}`;
      svg(stroke, "path", { d: `M${a.x} ${a.y} L${b.x} ${b.y} M${barb(0.45)} L${b.x} ${b.y} L${barb(-0.45)}`, stroke: colour, "stroke-width": line });
      if (text(node, "text")) {
        svg(stroke, "text", { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 - 6, fill: colour }).textContent = text(node, "text");
      }
    } else {
      const points = text(node, "points").split(/\s+/).filter(Boolean).map((point) => point.split(",").map(Number));
      const good = points.filter((point) => point.length === 2 && !point.some(Number.isNaN));
      svg(stroke, "polyline", { points: good.map(([px, py]) => `${x + px},${y + py}`).join(" "), stroke: colour, "stroke-width": number(node, "line", 2) });
    }
  }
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
    live.live.title = value;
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
  for (const [id, made] of state.made) {
    const at = place(id);
    made.el.style.left = `${at.x}px`;
    made.el.style.top = `${at.y}px`;
    made.el.classList.toggle("chosen", state.chosen?.node === id);
  }
  if (state.chosen?.node && !state.patch.nodes.has(state.chosen.node)) state.chosen = null;
  if (state.chosen?.wire && !isWired(state.chosen.wire)) state.chosen = null;
  drawWires();
  drawNotes();
  watch();
  byId("empty").hidden = state.patch.nodes.size > 0 || !socket || socket.readyState !== WebSocket.OPEN;
}

// Ask to be told what every output that holds a value holds.
function watch() {
  for (const ref of state.watched) {
    if (state.made.get(split(ref)[0])?.outs.has(split(ref)[1])) continue;
    state.watched.delete(ref);
    state.values.delete(ref);
    ask(`unwatch ${ref}`);
  }
  for (const [id, made] of state.made) {
    for (const [name, output] of made.outs) {
      const ref = `${id}.${name}`;
      if (output.port.flow !== "value" || state.watched.has(ref) || state.watched.size >= 400) continue;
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

function choose(chosen) {
  state.chosen = chosen;
  for (const [id, made] of state.made) made.el.classList.toggle("chosen", chosen?.node === id);
  drawWires();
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

function remove() {
  const { node, wire } = state.chosen ?? {};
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
  if (dot) {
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
  } else if (node && target.closest(".head") && event.button === 0) {
    choose({ node: node.dataset.id });
    const at = place(node.dataset.id);
    drag = { kind: "carry", id: node.dataset.id, x: event.clientX, y: event.clientY, from: at, moved: false };
  } else if (node) {
    choose({ node: node.dataset.id });
    return;
  } else if (target.classList?.contains("hit")) {
    choose({ wire: target.dataset.to });
    return;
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
});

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
  if (drag?.kind === "carry") {
    state.held = null;
    draw();
  }
  drag = null;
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
  if (event.target === paper || event.target === world) offer(event.clientX, event.clientY);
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
  if (node && state.chosen?.node !== node.dataset.id) choose({ node: node.dataset.id });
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
    for (const open of document.querySelectorAll("details[open]")) open.open = false;
    return choose(null);
  }
  if ((event.ctrlKey || event.metaKey) && !typing) {
    const k = key.toLowerCase();
    if (k === "z" || k === "y") {
      event.preventDefault();
      const redo = k === "y" || event.shiftKey;
      step(redo ? state.redo : state.undo, redo ? state.undo : state.redo);
    }
    return;
  }
  if (typing || event.altKey) return;
  const node = state.chosen?.node;
  if (key === "n" || key === "N") {
    event.preventDefault();
    offer(state.pointer.x, state.pointer.y);
  } else if (key === "f" || key === "F") fit();
  else if (key === "+" || key === "=") zoomAt(innerWidth / 2, innerHeight / 2, 1.2);
  else if (key === "-") zoomAt(innerWidth / 2, innerHeight / 2, 1 / 1.2);
  else if (key === "Delete" || key === "Backspace") {
    if (state.chosen) event.preventDefault();
    remove();
  } else if (key.startsWith("Arrow") && node && !event.target.closest?.("#tools, #foot")) {
    event.preventDefault();
    const by = event.shiftKey ? 40 : 8;
    const at = place(node);
    const to = { ArrowLeft: [-by, 0], ArrowRight: [by, 0], ArrowUp: [0, -by], ArrowDown: [0, by] }[key];
    moveTo(node, at.x + to[0], at.y + to[1]);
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
byId("undo").addEventListener("click", () => step(state.undo, state.redo));
byId("redo").addEventListener("click", () => step(state.redo, state.undo));
byId("fit").addEventListener("click", fit);

addEventListener("resize", view);

view();
open();
