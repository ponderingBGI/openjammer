//! `kind.sig`: a small signal language that `oj` compiles itself, straight to
//! a kind's WebAssembly module, with no compiler to install and no process
//! to start.
//!
//! A program is a list of lines, each `let <name> = <expression>` or
//! `<output> = <expression>`, run once for every sample. An expression reads
//! the kind's inputs by their names in `kind.oj`, the names bound above it,
//! numbers, `pi`, `tau` and `sr` (the sample rate), and calls the functions
//! of [`FUNCTIONS`]. The language has no loops, no recursion and no memory
//! of its own beyond the state of its stateful calls, so every sample takes
//! a time known when it is compiled: the program is refused when that time
//! is more than [`MAX_COST`] steps, its text longer than [`MAX_SOURCE`], or
//! its delay lines longer than [`MAX_DELAY_SECONDS`] together.
//!
//! The module it makes is an ordinary kind: it imports nothing, exports
//! `memory`, `oj_state_bytes` and `oj_process`, and keeps everything it
//! remembers in its node's state, which the host lays out and zeroes. Its
//! block loop calls nothing that allocates: it reads and writes the ports
//! and its state, and nothing else.

use oj_core::{Flow, KindSpec};
use std::collections::HashMap;
use wasm_encoder::{
    BlockType, CodeSection, ExportKind, ExportSection, Function, FunctionSection, Instruction as I,
    MemArg, MemArgTarget, MemorySection, MemoryType, Module, TypeSection, ValType,
};

/// The most bytes a `kind.sig` may hold.
pub const MAX_SOURCE: usize = 64 * 1024;

/// The most steps one sample may take: roughly the WebAssembly instructions
/// the program runs for each sample, the helpers it calls counted at their
/// length. Well inside a block's time at any sample rate (see the test
/// `a_program_at_the_cost_cap_runs_well_inside_a_block`).
pub const MAX_COST: u32 = 6000;

/// The most seconds of delay line one node may hold, all its `delay` calls
/// together. Each line is sized for [`MAX_RATE`].
pub const MAX_DELAY_SECONDS: f32 = 10.0;

/// The highest sample rate a delay line is sized for.
const MAX_RATE: f32 = 192_000.0;

/// The deepest an expression may nest.
const MAX_DEPTH: u32 = 200;

/// What the cache key of a compiled kind holds besides its files: a change
/// to the code this compiler makes changes it, so old modules are not taken.
pub const WRAPPER: &str = "kind.sig, compiled by oj: sig 1";

/// The functions a program may call: name, arguments, and what each does.
pub const FUNCTIONS: &[(&str, &str)] = &[
    ("min", "a, b"),
    ("max", "a, b"),
    ("clamp", "x, lo, hi"),
    ("abs", "x"),
    ("floor", "x"),
    ("sqrt", "x"),
    ("select", "c, a, b"),
    ("tanh", "x"),
    ("exp", "x"),
    ("sin", "x"),
    ("cos", "x"),
    ("mtof", "key"),
    ("phasor", "hz"),
    ("sine", "hz"),
    ("noise", "[seed]"),
    ("onepole", "x, hz"),
    ("smooth", "x, seconds"),
    ("biquad", "x, b0, b1, b2, a1, a2"),
    ("lowpass", "x, hz, q"),
    ("highpass", "x, hz, q"),
    ("bandpass", "x, hz, q"),
    ("delay", "x, seconds, [max seconds]"),
    ("env", "gate, attack, release"),
    ("prev", "name"),
    ("key", "note input"),
    ("gate", "note input"),
    ("vel", "note input"),
];

/// A place in the source, counted from 1.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Pos {
    /// The line, from 1.
    pub line: u32,
    /// The column, in characters from 1.
    pub col: u32,
}

/// Why a program was refused, and where.
#[derive(Debug, Clone, PartialEq)]
pub struct Error {
    /// Where.
    pub pos: Pos,
    /// Why, in one sentence.
    pub message: String,
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "kind.sig line {}, column {}: {}",
            self.pos.line, self.pos.col, self.message
        )
    }
}

fn fail<T>(pos: Pos, message: impl Into<String>) -> Result<T, Error> {
    Err(Error {
        pos,
        message: message.into(),
    })
}

/// Compile a program for the kind `spec`, whose manifest is `manifest`, to
/// a module. A manifest a program cannot serve is refused too, naming the
/// line of `kind.oj`.
pub fn compile(spec: &KindSpec, manifest: &str, source: &str) -> Result<Vec<u8>, String> {
    check_manifest(spec, manifest)?;
    let program = parse(source).map_err(|e| e.to_string())?;
    let module = Gen::new(spec)
        .program(&program)
        .map_err(|e| e.to_string())?;
    Ok(module)
}

// ---------------------------------------------------------------------------
// The manifest.

/// The line of `kind.oj` that starts with `first` (and `second`, when
/// given), counted from 1.
fn manifest_line(manifest: &str, first: &str, second: Option<&str>) -> usize {
    manifest
        .lines()
        .position(|line| {
            let mut words = line.split_whitespace();
            words.next() == Some(first) && second.is_none_or(|s| words.next() == Some(s))
        })
        .map_or(1, |n| n + 1)
}

fn check_manifest(spec: &KindSpec, manifest: &str) -> Result<(), String> {
    let at = |first: &str, second: Option<&str>| {
        format!("kind.oj line {}", manifest_line(manifest, first, second))
    };
    let refused = [
        (
            spec.time_limit.is_some() || spec.memory_limit.is_some(),
            "limit",
            "a kind.sig kind has no 'limit' lines: its limits are fixed",
        ),
        (
            spec.own_clock || spec.job,
            "clock",
            "a kind.sig kind runs on the patch's clock, so it has no 'clock' line",
        ),
        (
            !spec.needs.is_empty(),
            "needs",
            "a kind.sig kind reaches nothing outside itself, so it has no 'needs' lines",
        ),
        (
            !spec.sends.is_empty(),
            "sends",
            "a kind.sig kind sends nothing anywhere, so it has no 'sends' lines",
        ),
        (
            spec.costs.is_some(),
            "costs",
            "a kind.sig kind costs nothing to run, so it has no 'costs' line",
        ),
        (
            spec.converts.is_some(),
            "converts",
            "a kind.sig kind converts no formats, so it has no 'converts' line",
        ),
    ];
    if let Some((_, word, why)) = refused.iter().find(|(bad, _, _)| *bad) {
        return Err(format!("{}: {why}", at(word, None)));
    }
    for (side, ports) in [("in", &spec.ins), ("out", &spec.outs)] {
        for port in ports {
            let at = at(side, Some(&port.name));
            if !is_name(&port.name) || is_reserved(&port.name) {
                return Err(format!(
                    "{at}: kind.sig names its ports with letters, digits and _, and not 'let', \
                     'pi', 'tau' or 'sr', so '{}' cannot be one of its ports",
                    port.name
                ));
            }
            let fits = match (side, port.flow, port.ty.as_str()) {
                (_, Flow::Stream, _) => port.formats.iter().all(|f| f == "1"),
                (_, Flow::Value, "number") => true,
                ("in", Flow::Event, "trigger" | "note") => true,
                _ => false,
            };
            if !fits {
                return Err(format!(
                    "{at}: kind.sig reads and writes one channel of sound, numbers, and takes \
                     triggers and notes in, so the {} port '{}' cannot be one of its ports",
                    port.ty, port.name
                ));
            }
        }
    }
    Ok(())
}

fn is_name(word: &str) -> bool {
    let mut chars = word.chars();
    chars
        .next()
        .is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

fn is_reserved(word: &str) -> bool {
    matches!(word, "let" | "pi" | "tau" | "sr")
}

// ---------------------------------------------------------------------------
// Reading the text.

#[derive(Debug, Clone, PartialEq)]
enum Tok {
    Num(f32),
    Name(String),
    Op(&'static str),
    /// The end of a line, or `;`.
    End,
}

const OPS: &[&str] = &[
    "<=", ">=", "==", "!=", "<", ">", "+", "-", "*", "/", "%", "(", ")", ",", "=", ";",
];

fn lex(source: &str) -> Result<Vec<(Tok, Pos)>, Error> {
    let mut out = Vec::new();
    let (mut line, mut col) = (1u32, 1u32);
    let mut depth = 0u32;
    let mut chars = source.char_indices().peekable();
    if source.len() > MAX_SOURCE {
        // Where the text passes the cap.
        let before = source
            .char_indices()
            .take_while(|(i, _)| *i < MAX_SOURCE)
            .fold((1u32, 1u32), |(l, c), (_, ch)| match ch {
                '\n' => (l + 1, 1),
                _ => (l, c + 1),
            });
        return fail(
            Pos {
                line: before.0,
                col: before.1,
            },
            format!(
                "the program is longer than the {} KiB a kind.sig may hold",
                MAX_SOURCE / 1024
            ),
        );
    }
    while let Some(&(i, c)) = chars.peek() {
        let pos = Pos { line, col };
        if c == '\n' {
            chars.next();
            if depth == 0 {
                out.push((Tok::End, pos));
            }
            (line, col) = (line + 1, 1);
            continue;
        }
        if c.is_whitespace() {
            chars.next();
            col += 1;
            continue;
        }
        if c == '#' {
            while chars.peek().is_some_and(|&(_, c)| c != '\n') {
                chars.next();
            }
            continue;
        }
        if c.is_ascii_digit() || c == '.' {
            let start = i;
            let mut end = i;
            let mut last = ' ';
            while let Some(&(j, d)) = chars.peek() {
                let exponent_sign = (d == '-' || d == '+') && (last == 'e' || last == 'E');
                if d.is_ascii_digit() || d == '.' || d == 'e' || d == 'E' || exponent_sign {
                    last = d;
                    end = j + d.len_utf8();
                    chars.next();
                    col += 1;
                } else {
                    break;
                }
            }
            let text = &source[start..end];
            match text.parse::<f32>() {
                Ok(v) if v.is_finite() => out.push((Tok::Num(v), pos)),
                _ => return fail(pos, format!("'{text}' is not a number")),
            }
            continue;
        }
        if c.is_ascii_alphabetic() || c == '_' {
            let start = i;
            let mut end = i;
            while let Some(&(j, d)) = chars.peek() {
                if d.is_ascii_alphanumeric() || d == '_' {
                    end = j + 1;
                    chars.next();
                    col += 1;
                } else {
                    break;
                }
            }
            out.push((Tok::Name(source[start..end].to_string()), pos));
            continue;
        }
        let rest = &source[i..];
        let Some(op) = OPS.iter().find(|op| rest.starts_with(**op)) else {
            return fail(pos, format!("'{c}' is not part of kind.sig"));
        };
        for _ in 0..op.len() {
            chars.next();
        }
        col += op.len() as u32;
        match *op {
            "(" => depth += 1,
            ")" => depth = depth.saturating_sub(1),
            _ => {}
        }
        out.push((if *op == ";" { Tok::End } else { Tok::Op(op) }, pos));
    }
    out.push((Tok::End, Pos { line, col }));
    Ok(out)
}

#[derive(Debug, Clone)]
enum Expr {
    Num(f32),
    Name(String),
    Neg(Box<Node>),
    Bin(&'static str, Box<Node>, Box<Node>),
    Call(String, Vec<Node>),
}

#[derive(Debug, Clone)]
struct Node {
    expr: Expr,
    pos: Pos,
}

#[derive(Debug)]
enum Stmt {
    Let(String, Node, Pos),
    Set(String, Node, Pos),
}

struct Parser {
    toks: Vec<(Tok, Pos)>,
    at: usize,
    depth: u32,
}

fn parse(source: &str) -> Result<Vec<Stmt>, Error> {
    let mut p = Parser {
        toks: lex(source)?,
        at: 0,
        depth: 0,
    };
    let mut out = Vec::new();
    while p.at < p.toks.len() {
        if p.peek() == &Tok::End {
            p.at += 1;
            continue;
        }
        out.push(p.statement()?);
        match p.next() {
            (Tok::End, _) => {}
            (tok, pos) => {
                return fail(
                    pos,
                    format!(
                        "{} cannot come here: a line holds one statement",
                        said(&tok)
                    ),
                )
            }
        }
    }
    Ok(out)
}

fn said(tok: &Tok) -> String {
    match tok {
        Tok::Num(v) => format!("the number {v}"),
        Tok::Name(n) => format!("'{n}'"),
        Tok::Op(op) => format!("'{op}'"),
        Tok::End => "the end of the line".to_string(),
    }
}

impl Parser {
    fn peek(&self) -> &Tok {
        &self.toks[self.at.min(self.toks.len() - 1)].0
    }

    fn pos(&self) -> Pos {
        self.toks[self.at.min(self.toks.len() - 1)].1
    }

    fn next(&mut self) -> (Tok, Pos) {
        let tok = self.toks[self.at.min(self.toks.len() - 1)].clone();
        self.at += 1;
        tok
    }

    fn expect(&mut self, op: &'static str, what: &str) -> Result<(), Error> {
        match self.next() {
            (Tok::Op(found), _) if found == op => Ok(()),
            (tok, pos) => fail(pos, format!("{what} '{op}' comes here, not {}", said(&tok))),
        }
    }

    fn statement(&mut self) -> Result<Stmt, Error> {
        let (tok, pos) = self.next();
        match tok {
            Tok::Name(word) if word == "let" => {
                let (name, at) = self.next();
                let Tok::Name(name) = name else {
                    return fail(at, format!("a name comes after 'let', not {}", said(&name)));
                };
                if is_reserved(&name) {
                    return fail(
                        at,
                        format!("'{name}' is a word of the language and cannot be bound"),
                    );
                }
                self.expect("=", "after the name,")?;
                Ok(Stmt::Let(name, self.expr()?, at))
            }
            Tok::Name(name) => {
                self.expect("=", "a line is 'let <name> = ...' or '<output> = ...', so")?;
                Ok(Stmt::Set(name, self.expr()?, pos))
            }
            tok => fail(
                pos,
                format!(
                    "a line starts with 'let' or the name of an output, not {}",
                    said(&tok)
                ),
            ),
        }
    }

    fn deeper(&mut self, pos: Pos) -> Result<(), Error> {
        self.depth += 1;
        if self.depth > MAX_DEPTH {
            return fail(
                pos,
                format!("this expression nests more than {MAX_DEPTH} deep: split it with let"),
            );
        }
        Ok(())
    }

    fn expr(&mut self) -> Result<Node, Error> {
        let left = self.sum()?;
        if let Tok::Op(op @ ("<" | ">" | "<=" | ">=" | "==" | "!=")) = *self.peek() {
            let pos = self.pos();
            self.at += 1;
            let right = self.sum()?;
            return Ok(Node {
                expr: Expr::Bin(op, Box::new(left), Box::new(right)),
                pos,
            });
        }
        Ok(left)
    }

    /// A left-leaning chain of `op`s over `part`s: each link is one level
    /// deeper, so a long chain is held to the same depth as nesting.
    fn chain(
        &mut self,
        ops: &[&'static str],
        part: fn(&mut Parser) -> Result<Node, Error>,
    ) -> Result<Node, Error> {
        let start = self.depth;
        let mut left = part(self)?;
        while let Tok::Op(op) = *self.peek() {
            let Some(op) = ops.iter().find(|o| **o == op) else {
                break;
            };
            let pos = self.pos();
            self.at += 1;
            self.deeper(pos)?;
            let right = part(self)?;
            left = Node {
                expr: Expr::Bin(op, Box::new(left), Box::new(right)),
                pos,
            };
        }
        self.depth = start;
        Ok(left)
    }

    fn sum(&mut self) -> Result<Node, Error> {
        self.chain(&["+", "-"], Parser::product)
    }

    fn product(&mut self) -> Result<Node, Error> {
        self.chain(&["*", "/", "%"], Parser::unary)
    }

    fn unary(&mut self) -> Result<Node, Error> {
        if *self.peek() == Tok::Op("-") {
            let pos = self.pos();
            self.at += 1;
            self.deeper(pos)?;
            let inner = self.unary()?;
            self.depth -= 1;
            return Ok(Node {
                expr: Expr::Neg(Box::new(inner)),
                pos,
            });
        }
        self.primary()
    }

    fn primary(&mut self) -> Result<Node, Error> {
        let (tok, pos) = self.next();
        match tok {
            Tok::Num(v) => Ok(Node {
                expr: Expr::Num(v),
                pos,
            }),
            Tok::Name(name) if *self.peek() == Tok::Op("(") => {
                self.at += 1;
                self.deeper(pos)?;
                let mut args = Vec::new();
                if *self.peek() != Tok::Op(")") {
                    loop {
                        args.push(self.expr()?);
                        if *self.peek() == Tok::Op(",") {
                            self.at += 1;
                            continue;
                        }
                        break;
                    }
                }
                self.expect(")", "to close the call,")?;
                self.depth -= 1;
                Ok(Node {
                    expr: Expr::Call(name, args),
                    pos,
                })
            }
            Tok::Name(name) => Ok(Node {
                expr: Expr::Name(name),
                pos,
            }),
            Tok::Op("(") => {
                self.deeper(pos)?;
                let inner = self.expr()?;
                self.expect(")", "to close the bracket,")?;
                self.depth -= 1;
                Ok(inner)
            }
            tok => fail(
                pos,
                format!("a number, a name or '(' comes here, not {}", said(&tok)),
            ),
        }
    }
}

// ---------------------------------------------------------------------------
// Making the module.

/// Function indices of the module.
const F_STATE: u32 = 0;
const F_PROCESS: u32 = 1;
const F_TURNS: u32 = 2;
const F_EXP: u32 = 3;
const F_TANH: u32 = 4;

/// What the helpers cost, counted at their length.
const COST_TURNS: u32 = 24;
const COST_EXP: u32 = 34;
const COST_TANH: u32 = 18 + COST_EXP;

/// The parameters of `oj_process`.
const P_STATE: u32 = 0;
const P_TABLE: u32 = 1;
const P_FRAMES: u32 = 2;
const P_RATE: u32 = 3;

/// An event's bytes in a port's buffer, and where the events start.
const EVENT_HEAD: u64 = oj_core::abi::EVENT_HEAD as u64;
const EVENT_SHIFT: i32 = 4;
const _: () = assert!(oj_core::abi::EVENT_BYTES == 1 << EVENT_SHIFT);

fn mem(offset: u64) -> MemArg {
    MemArg {
        offset,
        align: 2,
        target: MemArgTarget::Memory(0),
        ordering: None,
    }
}

fn f(v: f32) -> I<'static> {
    I::F32Const(v.into())
}

/// What a name stands for.
#[derive(Clone, Copy)]
enum Var {
    /// A value in a local: a binding, an output once set, a number input,
    /// a trigger input.
    Local(u32),
    /// A stream input: its address is in the local.
    Stream(u32),
    /// A note input: its key, velocity and gate in the state at this offset.
    Note(u64),
    /// An output not set yet.
    Unset,
}

struct Gen<'a> {
    spec: &'a KindSpec,
    locals: Vec<ValType>,
    code: Vec<I<'static>>,
    cost: u32,
    state: u64,
    delay_seconds: f32,
    names: HashMap<String, Var>,
    /// The names `prev` reads, each with its slot and where it was first
    /// asked for.
    prevs: Vec<(String, u64, Pos)>,
    /// The local holding the byte offset of this frame in a stream buffer.
    off: u32,
}

impl<'a> Gen<'a> {
    fn new(spec: &'a KindSpec) -> Gen<'a> {
        Gen {
            spec,
            locals: Vec::new(),
            code: Vec::new(),
            cost: 0,
            state: 0,
            delay_seconds: 0.0,
            names: HashMap::new(),
            prevs: Vec::new(),
            off: 0,
        }
    }

    fn local(&mut self, ty: ValType) -> u32 {
        self.locals.push(ty);
        4 + self.locals.len() as u32 - 1
    }

    fn emit(&mut self, i: I<'static>) {
        self.cost += 1;
        self.code.push(i);
    }

    fn emits(&mut self, is: impl IntoIterator<Item = I<'static>>) {
        for i in is {
            self.emit(i);
        }
    }

    /// Room in a node's state, 4-byte aligned: its offset.
    fn room(&mut self, bytes: u64) -> u64 {
        let at = self.state;
        self.state += bytes.div_ceil(4) * 4;
        at
    }

    fn load(&mut self, offset: u64) {
        self.emits([I::LocalGet(P_STATE), I::F32Load(mem(offset))]);
    }

    /// Store the value in local `l` at `offset` of the state.
    fn store(&mut self, offset: u64, l: u32) {
        self.emits([
            I::LocalGet(P_STATE),
            I::LocalGet(l),
            I::F32Store(mem(offset)),
        ]);
    }

    /// Flush the value in local `l` to zero when it is too small to matter,
    /// so that a decaying state never slows the processor down, and to zero
    /// when it is not a number, so that it never sticks.
    fn flush(&mut self, l: u32) {
        self.emits([
            f(0.0),
            I::LocalGet(l),
            I::LocalGet(l),
            I::F32Abs,
            f(1.0e-20),
            I::F32Lt,
            I::LocalGet(l),
            I::LocalGet(l),
            I::F32Ne,
            I::I32Or,
            I::Select,
            I::LocalSet(l),
        ]);
    }

    fn program(mut self, program: &[Stmt]) -> Result<Vec<u8>, Error> {
        let spec = self.spec;
        let ports = spec.ins.len() + spec.outs.len();
        // The address of every port's buffer.
        let addr: Vec<u32> = (0..ports).map(|_| self.local(ValType::I32)).collect();
        for (p, &l) in addr.iter().enumerate() {
            self.code.extend([
                I::LocalGet(P_TABLE),
                I::I32Load(mem(4 * p as u64)),
                I::LocalSet(l),
            ]);
        }
        self.off = self.local(ValType::I32);
        let frame = self.local(ValType::I32);
        // Each event input: its count, the next event, and for a trigger
        // whether it fires at this frame.
        let mut events = Vec::new();
        for (p, port) in spec.ins.iter().enumerate() {
            match (port.flow, port.ty.as_str()) {
                (Flow::Stream, _) => {
                    self.names.insert(port.name.clone(), Var::Stream(addr[p]));
                }
                (Flow::Value, _) => {
                    let v = self.local(ValType::F32);
                    self.code
                        .extend([I::LocalGet(addr[p]), I::F32Load(mem(0)), I::LocalSet(v)]);
                    self.names.insert(port.name.clone(), Var::Local(v));
                }
                (Flow::Event, ty) => {
                    let count = self.local(ValType::I32);
                    let next = self.local(ValType::I32);
                    let max = oj_core::EVENTS_PER_BLOCK as i32;
                    // The count is the host's, and held to what fits anyway.
                    self.code.extend([
                        I::LocalGet(addr[p]),
                        I::I32Load(mem(0)),
                        I::LocalTee(count),
                        I::I32Const(max),
                        I::LocalGet(count),
                        I::I32Const(max),
                        I::I32LtU,
                        I::Select,
                        I::LocalSet(count),
                    ]);
                    let var = match ty {
                        "note" => Var::Note(self.room(12)),
                        _ => Var::Local(self.local(ValType::F32)),
                    };
                    self.names.insert(port.name.clone(), var);
                    events.push((addr[p], count, next, var));
                }
            }
        }
        let mut outs = Vec::new();
        for (o, port) in spec.outs.iter().enumerate() {
            let l = self.local(ValType::F32);
            outs.push((
                addr[spec.ins.len() + o],
                l,
                port.flow == Flow::Stream,
                None::<Pos>,
            ));
            self.names.insert(port.name.clone(), Var::Unset);
        }
        let prologue = std::mem::take(&mut self.code);
        self.cost = 0;
        // Each sample: the events that happen at it, then the program.
        let ev = self.local(ValType::I32);
        let word = self.local(ValType::I32);
        for &(at, count, next, var) in &events {
            if let Var::Local(t) = var {
                self.emits([f(0.0), I::LocalSet(t)]);
            }
            self.emits([
                I::Block(BlockType::Empty),
                I::Loop(BlockType::Empty),
                I::LocalGet(next),
                I::LocalGet(count),
                I::I32GeU,
                I::BrIf(1),
                I::LocalGet(at),
                I::LocalGet(next),
                I::I32Const(EVENT_SHIFT),
                I::I32Shl,
                I::I32Add,
                I::LocalTee(ev),
                I::I32Load(mem(EVENT_HEAD)),
                I::LocalGet(frame),
                I::I32GtU,
                I::BrIf(1),
            ]);
            match var {
                Var::Local(t) => self.emits([f(1.0), I::LocalSet(t)]),
                Var::Note(slot) => self.note(slot, ev, word),
                _ => {}
            }
            self.emits([
                I::LocalGet(next),
                I::I32Const(1),
                I::I32Add,
                I::LocalSet(next),
                I::Br(0),
                I::End,
                I::End,
            ]);
        }
        for stmt in program {
            match stmt {
                Stmt::Let(name, value, pos) => {
                    if spec.ins.iter().chain(&spec.outs).any(|p| p.name == *name) {
                        return fail(
                            *pos,
                            format!("'{name}' is a port of kind.oj: bind another name"),
                        );
                    }
                    if self.names.contains_key(name) {
                        return fail(
                            *pos,
                            format!("'{name}' is already bound: each name is bound once"),
                        );
                    }
                    self.expr(value)?;
                    let l = self.local(ValType::F32);
                    self.emit(I::LocalSet(l));
                    self.names.insert(name.clone(), Var::Local(l));
                    self.check_cost(*pos)?;
                }
                Stmt::Set(name, value, pos) => {
                    let Some(o) = spec.outs.iter().position(|p| p.name == *name) else {
                        let what = match self.names.get(name) {
                            Some(_) => format!("'{name}' is an input or a binding, and only an output is set"),
                            None => format!("there is no output '{name}' in kind.oj; write 'let {name} = ...' to bind a name"),
                        };
                        return fail(*pos, what);
                    };
                    if let Some(before) = outs[o].3 {
                        return fail(
                            *pos,
                            format!(
                                "the output '{name}' is set already, on line {}",
                                before.line
                            ),
                        );
                    }
                    self.expr(value)?;
                    let (at, l, stream, _) = outs[o];
                    self.emit(I::LocalSet(l));
                    if stream {
                        self.emits([
                            I::LocalGet(at),
                            I::LocalGet(self.off),
                            I::I32Add,
                            I::LocalGet(l),
                            I::F32Store(mem(0)),
                        ]);
                    }
                    outs[o].3 = Some(*pos);
                    self.names.insert(name.clone(), Var::Local(l));
                    self.check_cost(*pos)?;
                }
            }
        }
        let end = Pos {
            line: program.last().map_or(1, |s| match s {
                Stmt::Let(_, _, p) | Stmt::Set(_, _, p) => p.line,
            }),
            col: 1,
        };
        if let Some(o) = outs.iter().position(|o| o.3.is_none()) {
            return fail(
                end,
                format!(
                    "the output '{}' is never set: write '{} = ...'",
                    spec.outs[o].name, spec.outs[o].name
                ),
            );
        }
        // What `prev` reads at the next sample.
        for (name, slot, pos) in std::mem::take(&mut self.prevs) {
            let held = self.local(ValType::F32);
            self.read(&name, pos)?;
            self.emit(I::LocalSet(held));
            self.store(slot, held);
        }
        self.check_cost(end)?;
        let body = std::mem::take(&mut self.code);
        let mut code = prologue;
        code.extend([
            I::Block(BlockType::Empty),
            I::LocalGet(P_FRAMES),
            I::I32Const(0),
            I::I32LeS,
            I::BrIf(0),
            I::Loop(BlockType::Empty),
            I::LocalGet(frame),
            I::I32Const(2),
            I::I32Shl,
            I::LocalSet(self.off),
        ]);
        code.extend(body);
        code.extend([
            I::LocalGet(frame),
            I::I32Const(1),
            I::I32Add,
            I::LocalTee(frame),
            I::LocalGet(P_FRAMES),
            I::I32LtS,
            I::BrIf(0),
            I::End,
            I::End,
        ]);
        // A number output gives what it was at the block's last sample.
        for &(at, l, stream, _) in &outs {
            if !stream {
                code.extend([I::LocalGet(at), I::LocalGet(l), I::F32Store(mem(0))]);
            }
        }
        code.push(I::End);
        Ok(self.module(code))
    }

    fn check_cost(&self, pos: Pos) -> Result<(), Error> {
        if self.cost > MAX_COST {
            return fail(
                pos,
                format!(
                    "the program does more for each sample than a kind.sig may ({MAX_COST} steps) \
                     by here: make it smaller"
                ),
            );
        }
        Ok(())
    }

    /// Take one note event at `ev` into the note's state at `slot`: a note
    /// that starts is the one played, with its velocity, and its gate
    /// opens; the gate closes when that same key stops.
    fn note(&mut self, slot: u64, ev: u32, word: u32) {
        let s = P_STATE;
        self.emits([
            // A MIDI 2.0 channel voice message: type 4.
            I::LocalGet(ev),
            I::I32Load(mem(EVENT_HEAD + 4)),
            I::LocalTee(word),
            I::I32Const(28),
            I::I32ShrU,
            I::I32Const(4),
            I::I32Eq,
            I::If(BlockType::Empty),
            I::LocalGet(word),
            I::I32Const(20),
            I::I32ShrU,
            I::I32Const(0xf),
            I::I32And,
            I::I32Const(9),
            I::I32Eq,
            I::If(BlockType::Empty),
            // On: key, velocity, gate.
            I::LocalGet(s),
            I::LocalGet(word),
            I::I32Const(8),
            I::I32ShrU,
            I::I32Const(0x7f),
            I::I32And,
            I::F32ConvertI32U,
            I::F32Store(mem(slot)),
            I::LocalGet(s),
            I::LocalGet(ev),
            I::I32Load(mem(EVENT_HEAD + 8)),
            I::I32Const(16),
            I::I32ShrU,
            I::F32ConvertI32U,
            f(65535.0),
            I::F32Div,
            I::F32Store(mem(slot + 4)),
            I::LocalGet(s),
            f(1.0),
            I::F32Store(mem(slot + 8)),
            I::Else,
            // Off: the gate closes when the key is the one held.
            I::LocalGet(word),
            I::I32Const(20),
            I::I32ShrU,
            I::I32Const(0xf),
            I::I32And,
            I::I32Const(8),
            I::I32Eq,
            I::LocalGet(word),
            I::I32Const(8),
            I::I32ShrU,
            I::I32Const(0x7f),
            I::I32And,
            I::F32ConvertI32U,
            I::LocalGet(s),
            I::F32Load(mem(slot)),
            I::F32Eq,
            I::I32And,
            I::If(BlockType::Empty),
            I::LocalGet(s),
            f(0.0),
            I::F32Store(mem(slot + 8)),
            I::End,
            I::End,
            I::End,
        ]);
    }

    /// The value of a name.
    fn read(&mut self, name: &str, pos: Pos) -> Result<(), Error> {
        match self.names.get(name).copied() {
            Some(Var::Local(l)) => self.emit(I::LocalGet(l)),
            Some(Var::Stream(at)) => self.emits([
                I::LocalGet(at),
                I::LocalGet(self.off),
                I::I32Add,
                I::F32Load(mem(0)),
            ]),
            Some(Var::Note(_)) => {
                return fail(
                    pos,
                    format!("'{name}' is a note input: read it with key({name}), gate({name}) or vel({name})"),
                )
            }
            Some(Var::Unset) => {
                return fail(
                    pos,
                    format!("the output '{name}' is read before it is set: set it above, or read prev({name})"),
                )
            }
            None => match name {
                "pi" => self.emit(f(std::f32::consts::PI)),
                "tau" => self.emit(f(std::f32::consts::TAU)),
                "sr" => self.emit(I::LocalGet(P_RATE)),
                _ => return fail(pos, format!("there is no '{name}': it is not a port of kind.oj, nor bound above")),
            },
        }
        Ok(())
    }

    /// Code that leaves the value of `node` on the stack.
    fn expr(&mut self, node: &Node) -> Result<(), Error> {
        match &node.expr {
            Expr::Num(v) => self.emit(f(*v)),
            Expr::Name(name) => self.read(name, node.pos)?,
            Expr::Neg(inner) => {
                self.expr(inner)?;
                self.emit(I::F32Neg);
            }
            Expr::Bin(op, a, b) => {
                if *op == "%" {
                    // a - b * trunc(a / b)
                    let (x, y) = (self.local(ValType::F32), self.local(ValType::F32));
                    self.expr(a)?;
                    self.emit(I::LocalSet(x));
                    self.expr(b)?;
                    self.emit(I::LocalSet(y));
                    self.emits([
                        I::LocalGet(x),
                        I::LocalGet(y),
                        I::LocalGet(x),
                        I::LocalGet(y),
                        I::F32Div,
                        I::F32Trunc,
                        I::F32Mul,
                        I::F32Sub,
                    ]);
                    return Ok(());
                }
                self.expr(a)?;
                self.expr(b)?;
                let (i, compare) = match *op {
                    "+" => (I::F32Add, false),
                    "-" => (I::F32Sub, false),
                    "*" => (I::F32Mul, false),
                    "/" => (I::F32Div, false),
                    "<" => (I::F32Lt, true),
                    ">" => (I::F32Gt, true),
                    "<=" => (I::F32Le, true),
                    ">=" => (I::F32Ge, true),
                    "==" => (I::F32Eq, true),
                    _ => (I::F32Ne, true),
                };
                self.emit(i);
                if compare {
                    self.emit(I::F32ConvertI32U);
                }
            }
            Expr::Call(name, args) => self.call(name, args, node.pos)?,
        }
        Ok(())
    }

    fn arity(
        &self,
        name: &str,
        args: &[Node],
        pos: Pos,
        low: usize,
        high: usize,
    ) -> Result<(), Error> {
        if args.len() < low || args.len() > high {
            let takes = FUNCTIONS
                .iter()
                .find(|(n, _)| *n == name)
                .map_or("", |(_, a)| a);
            return fail(
                pos,
                format!(
                    "{name} takes ({takes}), not {} argument{}",
                    args.len(),
                    if args.len() == 1 { "" } else { "s" }
                ),
            );
        }
        Ok(())
    }

    /// A number written in the program, for an argument that sizes state.
    fn constant(node: &Node) -> Option<f32> {
        match &node.expr {
            Expr::Num(v) => Some(*v),
            Expr::Neg(inner) => Self::constant(inner).map(|v| -v),
            _ => None,
        }
    }

    /// Evaluate each of `args` into a new local, in order.
    fn into_locals(&mut self, args: &[Node]) -> Result<Vec<u32>, Error> {
        let mut out = Vec::with_capacity(args.len());
        for arg in args {
            self.expr(arg)?;
            let l = self.local(ValType::F32);
            self.emit(I::LocalSet(l));
            out.push(l);
        }
        Ok(out)
    }

    fn call(&mut self, name: &str, args: &[Node], pos: Pos) -> Result<(), Error> {
        let one = |g: &mut Gen, i: I<'static>| -> Result<(), Error> {
            g.arity(name, args, pos, 1, 1)?;
            g.expr(&args[0])?;
            g.emit(i);
            Ok(())
        };
        match name {
            "min" | "max" => {
                self.arity(name, args, pos, 2, 2)?;
                self.expr(&args[0])?;
                self.expr(&args[1])?;
                self.emit(if name == "min" { I::F32Min } else { I::F32Max });
            }
            "clamp" => {
                self.arity(name, args, pos, 3, 3)?;
                self.expr(&args[0])?;
                self.expr(&args[1])?;
                self.emit(I::F32Max);
                self.expr(&args[2])?;
                self.emit(I::F32Min);
            }
            "abs" => one(self, I::F32Abs)?,
            "floor" => one(self, I::F32Floor)?,
            "sqrt" => one(self, I::F32Sqrt)?,
            "tanh" => {
                one(self, I::Call(F_TANH))?;
                self.cost += COST_TANH;
            }
            "exp" => {
                one(self, I::Call(F_EXP))?;
                self.cost += COST_EXP;
            }
            "sin" | "cos" => {
                self.arity(name, args, pos, 1, 1)?;
                self.expr(&args[0])?;
                self.emits([f(1.0 / std::f32::consts::TAU), I::F32Mul]);
                if name == "cos" {
                    self.emits([f(0.25), I::F32Add]);
                }
                self.emit(I::Call(F_TURNS));
                self.cost += COST_TURNS;
            }
            "mtof" => {
                self.arity(name, args, pos, 1, 1)?;
                self.expr(&args[0])?;
                self.emits([
                    f(69.0),
                    I::F32Sub,
                    f(std::f32::consts::LN_2 / 12.0),
                    I::F32Mul,
                    I::Call(F_EXP),
                    f(440.0),
                    I::F32Mul,
                ]);
                self.cost += COST_EXP;
            }
            "select" => {
                self.arity(name, args, pos, 3, 3)?;
                self.expr(&args[1])?;
                self.expr(&args[2])?;
                self.expr(&args[0])?;
                self.emits([f(0.0), I::F32Gt, I::Select]);
            }
            "phasor" | "sine" => {
                self.arity(name, args, pos, 1, 1)?;
                self.phasor(&args[0])?;
                if name == "sine" {
                    self.emit(I::Call(F_TURNS));
                    self.cost += COST_TURNS;
                }
            }
            "noise" => self.noise(args, pos)?,
            "onepole" => {
                self.arity(name, args, pos, 2, 2)?;
                let v = self.into_locals(args)?;
                let slot = self.room(4);
                let last = self.local(ValType::F32);
                // As audio.lowpass: w = 2 pi hz / sr, k = w / (1 + w), and
                // the output moves k of the way to the input.
                let k = self.local(ValType::F32);
                self.emits([
                    f(6.283_185_5),
                    I::LocalGet(v[1]),
                    I::F32Mul,
                    I::LocalGet(P_RATE),
                    I::F32Div,
                    I::LocalTee(k),
                    f(1.0),
                    I::LocalGet(k),
                    I::F32Add,
                    I::F32Div,
                    I::LocalSet(k),
                ]);
                self.load(slot);
                self.emits([
                    I::LocalTee(last),
                    I::LocalGet(k),
                    I::LocalGet(v[0]),
                    I::LocalGet(last),
                    I::F32Sub,
                    I::F32Mul,
                    I::F32Add,
                    I::LocalSet(last),
                ]);
                self.flush(last);
                self.store(slot, last);
                self.emit(I::LocalGet(last));
            }
            "smooth" => {
                self.arity(name, args, pos, 2, 2)?;
                let v = self.into_locals(args)?;
                let slot = self.room(4);
                let last = self.local(ValType::F32);
                self.load(slot);
                // k = 1 / (1 + seconds * sr), as the prelude's smoothing.
                self.emits([
                    I::LocalTee(last),
                    f(1.0),
                    f(1.0),
                    I::LocalGet(v[1]),
                    f(0.0),
                    I::F32Max,
                    I::LocalGet(P_RATE),
                    I::F32Mul,
                    I::F32Add,
                    I::F32Div,
                    I::LocalGet(v[0]),
                    I::LocalGet(last),
                    I::F32Sub,
                    I::F32Mul,
                    I::F32Add,
                    I::LocalSet(last),
                ]);
                self.flush(last);
                self.store(slot, last);
                self.emit(I::LocalGet(last));
            }
            "biquad" => {
                self.arity(name, args, pos, 6, 6)?;
                let v = self.into_locals(args)?;
                self.biquad(v[0], [v[1], v[2], v[3], v[4], v[5]]);
            }
            "lowpass" | "highpass" | "bandpass" => {
                self.arity(name, args, pos, 3, 3)?;
                let v = self.into_locals(args)?;
                let c = self.rbj(name, v[1], v[2]);
                self.biquad(v[0], c);
            }
            "delay" => self.delay(args, pos)?,
            "env" => {
                self.arity(name, args, pos, 3, 3)?;
                let v = self.into_locals(args)?;
                let slot = self.room(4);
                let level = self.local(ValType::F32);
                // Up by 1 / (attack * sr) while the gate is open, down by
                // 1 / (release * sr) while it is shut, between 0 and 1.
                self.load(slot);
                self.emits([
                    I::LocalSet(level),
                    I::LocalGet(level),
                    f(1.0),
                    I::LocalGet(v[1]),
                    f(1.0e-4),
                    I::F32Max,
                    I::LocalGet(P_RATE),
                    I::F32Mul,
                    I::F32Div,
                    I::F32Add,
                    I::LocalGet(level),
                    f(1.0),
                    I::LocalGet(v[2]),
                    f(1.0e-4),
                    I::F32Max,
                    I::LocalGet(P_RATE),
                    I::F32Mul,
                    I::F32Div,
                    I::F32Sub,
                    I::LocalGet(v[0]),
                    f(0.0),
                    I::F32Gt,
                    I::Select,
                    f(0.0),
                    I::F32Max,
                    f(1.0),
                    I::F32Min,
                    I::LocalSet(level),
                ]);
                self.flush(level);
                self.store(slot, level);
                self.emit(I::LocalGet(level));
            }
            "prev" => {
                self.arity(name, args, pos, 1, 1)?;
                let Expr::Name(target) = &args[0].expr else {
                    return fail(
                        args[0].pos,
                        "prev takes a name, the one whose value at the sample before it gives",
                    );
                };
                if matches!(self.names.get(target.as_str()), Some(Var::Note(_))) {
                    return fail(
                        args[0].pos,
                        format!("'{target}' is a note input: prev takes a number"),
                    );
                }
                let slot = match self.prevs.iter().find(|(n, _, _)| n == target) {
                    Some((_, slot, _)) => *slot,
                    None => {
                        let slot = self.room(4);
                        self.prevs.push((target.clone(), slot, args[0].pos));
                        slot
                    }
                };
                self.load(slot);
            }
            "key" | "gate" | "vel" => {
                self.arity(name, args, pos, 1, 1)?;
                let note = match &args[0].expr {
                    Expr::Name(n) => match self.names.get(n.as_str()) {
                        Some(Var::Note(slot)) => Some(*slot),
                        _ => None,
                    },
                    _ => None,
                };
                let Some(slot) = note else {
                    return fail(
                        args[0].pos,
                        format!("{name} reads a note input of kind.oj, by its name"),
                    );
                };
                let at = match name {
                    "key" => 0,
                    "vel" => 4,
                    _ => 8,
                };
                self.load(slot + at);
            }
            _ => return fail(pos, format!("'{name}' is not a function of kind.sig")),
        }
        Ok(())
    }

    /// Where a wave is in its cycle, 0 to 1, before this sample moves it on
    /// by hz / sr: as audio.sine moves its phase.
    fn phasor(&mut self, hz: &Node) -> Result<(), Error> {
        self.expr(hz)?;
        let step = self.local(ValType::F32);
        let phase = self.local(ValType::F32);
        let now = self.local(ValType::F32);
        self.emit(I::LocalSet(step));
        let slot = self.room(4);
        self.load(slot);
        self.emits([
            I::LocalTee(now),
            I::LocalGet(step),
            I::LocalGet(P_RATE),
            I::F32Div,
            I::F32Add,
            I::LocalSet(phase),
            // Past a whole turn: drop the whole turns.
            I::LocalGet(phase),
            f(1.0),
            I::F32Ge,
            I::If(BlockType::Empty),
            I::LocalGet(phase),
            I::LocalGet(phase),
            I::I32TruncSatF32S,
            I::F32ConvertI32S,
            I::F32Sub,
            I::LocalSet(phase),
            I::End,
            // Below zero (a negative hz): back into the turn.
            I::LocalGet(phase),
            f(0.0),
            I::F32Lt,
            I::If(BlockType::Empty),
            I::LocalGet(phase),
            I::LocalGet(phase),
            I::I32TruncSatF32S,
            I::F32ConvertI32S,
            I::F32Sub,
            f(1.0),
            I::F32Add,
            I::LocalSet(phase),
            I::End,
            // Anything else (not a number, too far for a whole number of
            // turns to be dropped) starts again from 0.
            I::LocalGet(phase),
            f(0.0),
            I::LocalGet(phase),
            f(0.0),
            I::F32Ge,
            I::LocalGet(phase),
            f(1.0),
            I::F32Le,
            I::I32And,
            I::Select,
            I::LocalSet(phase),
        ]);
        self.store(slot, phase);
        self.emit(I::LocalGet(now));
        Ok(())
    }

    fn noise(&mut self, args: &[Node], pos: Pos) -> Result<(), Error> {
        self.arity("noise", args, pos, 0, 1)?;
        let seed = match args.first() {
            None => 0.0,
            Some(arg) => match Self::constant(arg) {
                Some(v) => v,
                None => return fail(arg.pos, "noise takes its seed as a number written here"),
            },
        };
        // A seed that is never 0, which xorshift would keep.
        let start = (seed.to_bits() ^ 0x9e37_79b9).max(1) as i32;
        let slot = self.room(4);
        let s = self.local(ValType::I32);
        self.emits([
            I::LocalGet(P_STATE),
            I::I32Load(mem(slot)),
            I::LocalTee(s),
            I::I32Eqz,
            I::If(BlockType::Empty),
            I::I32Const(start),
            I::LocalSet(s),
            I::End,
            // xorshift32
            I::LocalGet(s),
            I::LocalGet(s),
            I::I32Const(13),
            I::I32Shl,
            I::I32Xor,
            I::LocalTee(s),
            I::LocalGet(s),
            I::I32Const(17),
            I::I32ShrU,
            I::I32Xor,
            I::LocalTee(s),
            I::LocalGet(s),
            I::I32Const(5),
            I::I32Shl,
            I::I32Xor,
            I::LocalSet(s),
            I::LocalGet(P_STATE),
            I::LocalGet(s),
            I::I32Store(mem(slot)),
            I::LocalGet(s),
            I::F32ConvertI32S,
            f(1.0 / 2_147_483_648.0),
            I::F32Mul,
        ]);
        Ok(())
    }

    /// The coefficients of one of the filters of the Audio EQ Cookbook, in
    /// new locals: b0, b1, b2, a1, a2, all divided by a0.
    fn rbj(&mut self, name: &str, hz: u32, q: u32) -> [u32; 5] {
        let [cos, alpha, a0] = [0; 3].map(|_| self.local(ValType::F32));
        let c = [0; 5].map(|_| self.local(ValType::F32));
        // w = tau * clamp(hz, 1, 0.49 sr) / sr, in turns for the helper.
        self.emits([
            I::LocalGet(hz),
            f(1.0),
            I::F32Max,
            I::LocalGet(P_RATE),
            f(0.49),
            I::F32Mul,
            I::F32Min,
            I::LocalGet(P_RATE),
            I::F32Div,
            I::LocalTee(a0),
            f(0.25),
            I::F32Add,
            I::Call(F_TURNS),
            I::LocalSet(cos),
            // alpha = sin(w) / (2 q), q at least 0.05.
            I::LocalGet(a0),
            I::Call(F_TURNS),
            f(2.0),
            I::LocalGet(q),
            f(0.05),
            I::F32Max,
            I::F32Mul,
            I::F32Div,
            I::LocalSet(alpha),
            f(1.0),
            I::LocalGet(alpha),
            I::F32Add,
            I::LocalSet(a0),
        ]);
        self.cost += 2 * COST_TURNS;
        let over_a0 = |g: &mut Gen, l: u32| {
            g.emits([I::LocalGet(l), I::LocalGet(a0), I::F32Div, I::LocalSet(l)]);
        };
        match name {
            "lowpass" | "highpass" => {
                let sign = if name == "lowpass" { -1.0 } else { 1.0 };
                // b1 = 1 -+ cos, b0 = b2 = b1 / 2 (lowpass); for the
                // highpass b1 = -(1 + cos).
                self.emits([
                    f(1.0),
                    I::LocalGet(cos),
                    f(sign),
                    I::F32Mul,
                    I::F32Add,
                    I::LocalTee(c[1]),
                    f(0.5),
                    I::F32Mul,
                    I::LocalTee(c[0]),
                    I::LocalSet(c[2]),
                ]);
                if name == "highpass" {
                    self.emits([I::LocalGet(c[1]), I::F32Neg, I::LocalSet(c[1])]);
                }
            }
            _ => {
                self.emits([
                    I::LocalGet(alpha),
                    I::LocalTee(c[0]),
                    I::F32Neg,
                    I::LocalSet(c[2]),
                    f(0.0),
                    I::LocalSet(c[1]),
                ]);
            }
        }
        self.emits([
            f(-2.0),
            I::LocalGet(cos),
            I::F32Mul,
            I::LocalSet(c[3]),
            f(1.0),
            I::LocalGet(alpha),
            I::F32Sub,
            I::LocalSet(c[4]),
        ]);
        for l in c {
            over_a0(self, l);
        }
        c
    }

    /// A biquad in transposed direct form II.
    fn biquad(&mut self, x: u32, [b0, b1, b2, a1, a2]: [u32; 5]) {
        let slot = self.room(8);
        let [y, z1, z2] = [0; 3].map(|_| self.local(ValType::F32));
        self.load(slot);
        self.emit(I::LocalSet(z1));
        self.load(slot + 4);
        self.emits([
            I::LocalSet(z2),
            // y = b0 x + z1
            I::LocalGet(b0),
            I::LocalGet(x),
            I::F32Mul,
            I::LocalGet(z1),
            I::F32Add,
            I::LocalSet(y),
            // z1 = b1 x - a1 y + z2
            I::LocalGet(b1),
            I::LocalGet(x),
            I::F32Mul,
            I::LocalGet(a1),
            I::LocalGet(y),
            I::F32Mul,
            I::F32Sub,
            I::LocalGet(z2),
            I::F32Add,
            I::LocalSet(z1),
            // z2 = b2 x - a2 y
            I::LocalGet(b2),
            I::LocalGet(x),
            I::F32Mul,
            I::LocalGet(a2),
            I::LocalGet(y),
            I::F32Mul,
            I::F32Sub,
            I::LocalSet(z2),
        ]);
        self.flush(z1);
        self.flush(z2);
        self.store(slot, z1);
        self.store(slot + 4, z2);
        self.emit(I::LocalGet(y));
    }

    fn delay(&mut self, args: &[Node], pos: Pos) -> Result<(), Error> {
        self.arity("delay", args, pos, 2, 3)?;
        let longest = match args.get(2) {
            None => 1.0,
            Some(arg) => match Self::constant(arg) {
                Some(v) if v > 0.0 && v <= MAX_DELAY_SECONDS => v,
                _ => {
                    return fail(
                        arg.pos,
                        format!(
                            "delay's longest time is a number of seconds written here, above 0 \
                             and at most {MAX_DELAY_SECONDS}"
                        ),
                    )
                }
            },
        };
        self.delay_seconds += longest;
        if self.delay_seconds > MAX_DELAY_SECONDS {
            return fail(
                pos,
                format!(
                    "the delays of a kind.sig hold at most {MAX_DELAY_SECONDS} seconds together, \
                     and with this one they hold {} (a delay holds 1 second unless its third \
                     argument says less or more)",
                    self.delay_seconds
                ),
            );
        }
        let v = self.into_locals(&args[..2])?;
        let len = (longest * MAX_RATE).ceil() as u32 + 2;
        let slot = self.room(4 + 4 * len as u64);
        let line = slot + 4;
        let [w, at, before] = [0; 3].map(|_| self.local(ValType::I32));
        let [d, part, x] = [0; 3].map(|_| self.local(ValType::F32));
        let len = len as i32;
        self.emits([
            // Where this sample goes: a stored place past the end (a state
            // laid out by another program) starts again at 0.
            I::LocalGet(P_STATE),
            I::I32Load(mem(slot)),
            I::LocalTee(w),
            I::I32Const(0),
            I::LocalGet(w),
            I::I32Const(len),
            I::I32LtU,
            I::Select,
            I::LocalSet(w),
            // The input, a number or 0.
            I::LocalGet(v[0]),
            f(0.0),
            I::LocalGet(v[0]),
            I::LocalGet(v[0]),
            I::F32Eq,
            I::Select,
            I::LocalSet(x),
            I::LocalGet(P_STATE),
            I::LocalGet(w),
            I::I32Const(2),
            I::I32Shl,
            I::I32Add,
            I::LocalGet(x),
            I::F32Store(mem(line)),
            // How far back, in samples: 0 to len - 2, a number.
            I::LocalGet(v[1]),
            I::LocalGet(P_RATE),
            I::F32Mul,
            f(0.0),
            I::F32Max,
            f((len - 2) as f32),
            I::F32Min,
            I::LocalTee(d),
            f(0.0),
            I::LocalGet(d),
            I::LocalGet(d),
            I::F32Eq,
            I::Select,
            I::LocalTee(d),
            I::I32TruncSatF32U,
            I::LocalTee(at),
            I::F32ConvertI32U,
            I::LocalGet(d),
            I::F32Sub,
            I::F32Neg,
            I::LocalSet(part),
            // at = w - whole, wrapped; before = at - 1, wrapped.
            I::LocalGet(w),
            I::LocalGet(at),
            I::I32Sub,
            I::LocalTee(at),
            I::LocalGet(at),
            I::I32Const(len),
            I::I32Add,
            I::LocalGet(at),
            I::I32Const(0),
            I::I32GeS,
            I::Select,
            I::LocalTee(at),
            I::I32Const(1),
            I::I32Sub,
            I::LocalTee(before),
            I::LocalGet(before),
            I::I32Const(len),
            I::I32Add,
            I::LocalGet(before),
            I::I32Const(0),
            I::I32GeS,
            I::Select,
            I::LocalSet(before),
            // The next place.
            I::LocalGet(P_STATE),
            I::LocalGet(w),
            I::I32Const(1),
            I::I32Add,
            I::LocalTee(w),
            I::I32Const(0),
            I::LocalGet(w),
            I::I32Const(len),
            I::I32LtS,
            I::Select,
            I::I32Store(mem(slot)),
            // a + part (b - a)
            I::LocalGet(P_STATE),
            I::LocalGet(at),
            I::I32Const(2),
            I::I32Shl,
            I::I32Add,
            I::F32Load(mem(line)),
            I::LocalTee(d),
            I::LocalGet(part),
            I::LocalGet(P_STATE),
            I::LocalGet(before),
            I::I32Const(2),
            I::I32Shl,
            I::I32Add,
            I::F32Load(mem(line)),
            I::LocalGet(d),
            I::F32Sub,
            I::F32Mul,
            I::F32Add,
        ]);
        Ok(())
    }

    fn module(self, process: Vec<I<'static>>) -> Vec<u8> {
        let mut types = TypeSection::new();
        types.ty().function([], [ValType::I32]);
        types
            .ty()
            .function([ValType::I32, ValType::I32, ValType::I32, ValType::F32], []);
        types.ty().function([ValType::F32], [ValType::F32]);
        let mut functions = FunctionSection::new();
        for ty in [0, 1, 2, 2, 2] {
            functions.function(ty);
        }
        let mut memory = MemorySection::new();
        memory.memory(MemoryType {
            minimum: 1,
            maximum: None,
            memory64: false,
            shared: false,
            page_size_log2: None,
        });
        let mut exports = ExportSection::new();
        exports.export("memory", ExportKind::Memory, 0);
        exports.export("oj_state_bytes", ExportKind::Func, F_STATE);
        exports.export("oj_process", ExportKind::Func, F_PROCESS);
        let mut code = CodeSection::new();
        let bytes = self.state.max(4).next_multiple_of(16);
        let mut state = Function::new([]);
        state.instruction(&I::I32Const(bytes as i32));
        state.instruction(&I::End);
        code.function(&state);
        let mut locals: Vec<(u32, ValType)> = Vec::new();
        for ty in &self.locals {
            match locals.last_mut() {
                Some((n, last)) if last == ty => *n += 1,
                _ => locals.push((1, *ty)),
            }
        }
        let mut process_fn = Function::new(locals);
        for i in &process {
            process_fn.instruction(i);
        }
        code.function(&process_fn);
        code.function(&turns());
        code.function(&exp());
        code.function(&tanh());
        let mut module = Module::new();
        module
            .section(&types)
            .section(&functions)
            .section(&memory)
            .section(&exports)
            .section(&code);
        module.finish()
    }
}

/// sine(turns) of the prelude, operation for operation, so that a `sine`
/// here plays what audio.sine plays.
fn turns() -> Function {
    let (t, x, s, y) = (0, 1, 2, 3);
    let mut func = Function::new([(3, ValType::F32)]);
    for i in [
        I::LocalGet(t),
        I::LocalGet(t),
        I::I32TruncSatF32S,
        I::F32ConvertI32S,
        I::F32Sub,
        I::LocalSet(x),
        I::LocalGet(x),
        f(1.0),
        I::F32Add,
        I::LocalGet(x),
        I::LocalGet(x),
        f(0.0),
        I::F32Lt,
        I::Select,
        I::LocalSet(x),
        f(2.0),
        I::LocalGet(x),
        I::F32Mul,
        f(1.0),
        I::F32Sub,
        I::LocalSet(s),
        f(-4.0),
        I::LocalGet(s),
        I::F32Mul,
        f(1.0),
        I::LocalGet(s),
        I::F32Abs,
        I::F32Sub,
        I::F32Mul,
        I::LocalSet(y),
        f(0.225),
        I::LocalGet(y),
        I::LocalGet(y),
        I::F32Abs,
        I::F32Mul,
        I::LocalGet(y),
        I::F32Sub,
        I::F32Mul,
        I::LocalGet(y),
        I::F32Add,
        I::End,
    ] {
        func.instruction(&i);
    }
    func
}

/// e^x: 2^(x log2 e), the whole part of the power put in the exponent of a
/// float and the rest from a polynomial. Relative error about 2e-7.
fn exp() -> Function {
    let (x, n, p, poly) = (0, 1, 2, 3);
    let mut func = Function::new([(3, ValType::F32)]);
    for i in [
        I::LocalGet(x),
        f(-87.0),
        I::F32Max,
        f(88.0),
        I::F32Min,
        f(std::f32::consts::LOG2_E),
        I::F32Mul,
        I::LocalTee(p),
        I::F32Floor,
        I::LocalSet(n),
        I::LocalGet(p),
        I::LocalGet(n),
        I::F32Sub,
        I::LocalSet(p),
        I::LocalGet(p),
        f(1.333_355_8e-3),
        I::F32Mul,
        f(9.618_129e-3),
        I::F32Add,
        I::LocalGet(p),
        I::F32Mul,
        f(5.550_411e-2),
        I::F32Add,
        I::LocalGet(p),
        I::F32Mul,
        f(0.240_226_5),
        I::F32Add,
        I::LocalGet(p),
        I::F32Mul,
        f(std::f32::consts::LN_2),
        I::F32Add,
        I::LocalGet(p),
        I::F32Mul,
        f(1.0),
        I::F32Add,
        I::LocalSet(poly),
        I::LocalGet(poly),
        I::LocalGet(n),
        I::I32TruncSatF32S,
        I::I32Const(127),
        I::I32Add,
        I::I32Const(23),
        I::I32Shl,
        I::F32ReinterpretI32,
        I::F32Mul,
        I::End,
    ] {
        func.instruction(&i);
    }
    func
}

/// tanh(x) = (e^2x - 1) / (e^2x + 1), and x itself near 0, where that loses
/// its precision.
fn tanh() -> Function {
    let (x, e) = (0, 1);
    let mut func = Function::new([(1, ValType::F32)]);
    for i in [
        I::LocalGet(x),
        I::LocalGet(x),
        f(-9.0),
        I::F32Max,
        f(9.0),
        I::F32Min,
        f(2.0),
        I::F32Mul,
        I::Call(F_EXP),
        I::LocalTee(e),
        f(1.0),
        I::F32Sub,
        I::LocalGet(e),
        f(1.0),
        I::F32Add,
        I::F32Div,
        I::LocalGet(x),
        I::F32Abs,
        f(0.005),
        I::F32Lt,
        I::Select,
        I::End,
    ] {
        func.instruction(&i);
    }
    func
}
