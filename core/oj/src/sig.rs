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
    // Just after the last token: where a program that ends too soon ends.
    let mut after = Pos { line: 1, col: 1 };
    let mut seen = 0;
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
        if out.len() != seen {
            seen = out.len();
            if out.last().is_some_and(|(tok, _)| *tok != Tok::End) {
                after = Pos { line, col };
            }
        }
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
    if out.len() != seen && out.last().is_some_and(|(tok, _)| *tok != Tok::End) {
        after = Pos { line, col };
    }
    out.push((Tok::End, after));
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
    /// Levels of the tree from here down: 1 for a number or a name. The
    /// code is made by walking the tree, so its height is held to
    /// [`MAX_DEPTH`], however it was written.
    height: u32,
}

impl Node {
    /// A node of the tree, refused when the tree would be too high.
    fn new(expr: Expr, pos: Pos) -> Result<Node, Error> {
        let below = match &expr {
            Expr::Num(_) | Expr::Name(_) => 0,
            Expr::Neg(inner) => inner.height,
            Expr::Bin(_, left, right) => left.height.max(right.height),
            Expr::Call(_, args) => args.iter().map(|a| a.height).max().unwrap_or(0),
        };
        if below + 1 > MAX_DEPTH {
            return fail(
                pos,
                format!("this expression nests more than {MAX_DEPTH} deep: split it with let"),
            );
        }
        Ok(Node {
            expr,
            pos,
            height: below + 1,
        })
    }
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
            self.at += 1;
            let right = self.sum()?;
            let pos = left.pos;
            return Node::new(Expr::Bin(op, Box::new(left), Box::new(right)), pos);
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
            let at = left.pos;
            left = Node::new(Expr::Bin(op, Box::new(left), Box::new(right)), at)?;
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
            return Node::new(Expr::Neg(Box::new(inner)), pos);
        }
        self.primary()
    }

    fn primary(&mut self) -> Result<Node, Error> {
        let (tok, pos) = self.next();
        match tok {
            Tok::Num(v) => Node::new(Expr::Num(v), pos),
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
                Node::new(Expr::Call(name, args), pos)
            }
            Tok::Name(name) => Node::new(Expr::Name(name), pos),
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
const COST_EXP: u32 = 57;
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
    /// Each delay's read of its newest place, by where it is in the code,
    /// with the locals of its time in samples and its input: see `dry`.
    newest: Vec<(usize, u32, u32)>,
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
            newest: Vec::new(),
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
                        "note" => Var::Note(self.room(16)),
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
            // An effect's input and output often share a name: the name
            // reads the input, and setting it sets the output.
            self.names.entry(port.name.clone()).or_insert(Var::Unset);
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
                        let input = spec.ins.iter().any(|p| p.name == *name);
                        let what = match self.names.get(name) {
                            Some(_) if input => format!("'{name}' is an input, and only an output is set"),
                            Some(_) => format!("'{name}' is a binding, and only an output is set"),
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
                    if !spec.ins.iter().any(|p| p.name == *name) {
                        self.names.insert(name.clone(), Var::Local(l));
                    }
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
        // The run for no frames, before time starts, gives the number
        // outputs their values: the program runs once as for a first
        // sample, with every store left out, so no state moves on and no
        // stream is written.
        // A delay of less than a sample reads the place it has just
        // written, so there it takes its input itself: what that place
        // would hold.
        let newest = std::mem::take(&mut self.newest);
        let dry = body.iter().enumerate().flat_map(|(n, i)| match i {
            I::F32Store(_) | I::I32Store(_) => vec![I::Drop, I::Drop],
            other => match newest.iter().find(|(at, ..)| *at == n) {
                Some(&(_, d, x)) => vec![
                    other.clone(),
                    I::LocalGet(x),
                    I::LocalGet(d),
                    f(1.0),
                    I::F32Ge,
                    I::Select,
                ],
                None => vec![other.clone()],
            },
        });
        let mut code = prologue;
        code.extend([
            I::LocalGet(P_FRAMES),
            I::I32Const(0),
            I::I32LeS,
            I::If(BlockType::Empty),
            I::I32Const(0),
            I::LocalSet(self.off),
        ]);
        code.extend(dry);
        code.extend([
            I::Else,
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

    /// Take one note event at `ev` into the note's state at `slot` (key,
    /// velocity, gate, channel): a note that starts is the one played, with
    /// its velocity, and its gate opens; the gate closes when that same key
    /// stops on the same channel.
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
            I::LocalGet(s),
            I::LocalGet(word),
            I::I32Const(16),
            I::I32ShrU,
            I::I32Const(0xf),
            I::I32And,
            I::I32Store(mem(slot + 12)),
            I::Else,
            // Off: the gate closes when the key and its channel are the
            // ones held.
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
            I::LocalGet(word),
            I::I32Const(16),
            I::I32ShrU,
            I::I32Const(0xf),
            I::I32And,
            I::LocalGet(s),
            I::I32Load(mem(slot + 12)),
            I::I32Eq,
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
                    // a - b * trunc(a / b), in 64 bits: the quotient of
                    // any two 32-bit numbers fits there, and while it is
                    // below 2^29 the remainder is exact. From 2^29 on what
                    // is left may be wrong (of the wrong sign, or as large
                    // as b), so it is 0, as for a % 0: past the limit is
                    // looked at on the quotient itself, and a result that
                    // is still not less than b is 0 too.
                    let (x, y) = (self.local(ValType::F64), self.local(ValType::F64));
                    let (q, r) = (self.local(ValType::F64), self.local(ValType::F64));
                    self.expr(a)?;
                    self.emits([I::F64PromoteF32, I::LocalSet(x)]);
                    self.expr(b)?;
                    self.emits([
                        I::F64PromoteF32,
                        I::LocalSet(y),
                        I::LocalGet(x),
                        I::LocalGet(x),
                        I::LocalGet(y),
                        I::F64Div,
                        I::LocalTee(q),
                        I::F64Trunc,
                        I::LocalGet(y),
                        I::F64Mul,
                        I::F64Sub,
                        I::LocalTee(r),
                        I::F64Const(0.0.into()),
                        I::LocalGet(r),
                        I::F64Abs,
                        I::LocalGet(y),
                        I::F64Abs,
                        I::F64Lt,
                        I::LocalGet(q),
                        I::F64Abs,
                        I::F64Const(((1u64 << 29) as f64).into()),
                        I::F64Lt,
                        I::I32And,
                        I::Select,
                        I::F32DemoteF64,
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
    fn eval_locals(&mut self, args: &[Node]) -> Result<Vec<u32>, Error> {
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
                let v = self.eval_locals(args)?;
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
                let v = self.eval_locals(args)?;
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
                let v = self.eval_locals(args)?;
                self.biquad(v[0], [v[1], v[2], v[3], v[4], v[5]]);
            }
            "lowpass" | "highpass" | "bandpass" => {
                self.arity(name, args, pos, 3, 3)?;
                let v = self.eval_locals(args)?;
                let c = self.rbj(name, v[1], v[2]);
                self.biquad(v[0], c);
            }
            "delay" => self.delay(args, pos)?,
            "env" => {
                self.arity(name, args, pos, 3, 3)?;
                let v = self.eval_locals(args)?;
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
        let v = self.eval_locals(&args[..2])?;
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
            // How far back, in samples: 0 to the longest time at this
            // rate, and never past the line's end, a number.
            I::LocalGet(v[1]),
            I::LocalGet(P_RATE),
            I::F32Mul,
            f(0.0),
            I::F32Max,
            f(longest),
            I::LocalGet(P_RATE),
            I::F32Mul,
            I::F32Min,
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
        ]);
        // The run for no frames writes nothing: there, a time under one
        // sample (`d` still holds it) reads `x` here instead.
        self.newest.push((self.code.len() - 1, d, x));
        self.emits([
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
        // The block's code reads and writes memory the host laid out, and
        // never asks for more.
        debug_assert!(!process.iter().any(|i| matches!(
            i,
            I::MemoryGrow(_) | I::MemoryFill(_) | I::MemoryCopy { .. }
        )));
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
/// float and the rest from a polynomial. Relative error within 3e-7.
/// ln 2 in two parts: the first with few enough bits that n times it is
/// exact for every n `exp` meets.
const LN2_HI: f32 = 0.693_145_75;
const LN2_LO: f32 = 1.428_606_8e-6;

fn exp() -> Function {
    let (x, n, p, poly, whole, half) = (0, 1, 2, 3, 4, 5);
    let mut func = Function::new([(3, ValType::F32), (2, ValType::I32)]);
    // 2^p for p in -1/2..1/2: its Taylor series to p^6, within 2e-7.
    let terms = [
        1.540_353e-4,
        1.333_355_8e-3,
        9.618_129e-3,
        5.550_411e-2,
        0.240_226_5,
        std::f32::consts::LN_2,
        1.0,
    ];
    // x = n ln 2 + r, with ln 2 in two parts so that r keeps its
    // precision for a large x; then e^x = 2^n 2^p, p = r / ln 2.
    let mut code = vec![
        I::LocalGet(x),
        f(-87.0),
        I::F32Max,
        // ln of the largest number: from here on it is that number.
        f(88.722_84),
        I::F32Min,
        I::LocalTee(x),
        f(std::f32::consts::LOG2_E),
        I::F32Mul,
        I::F32Nearest,
        I::LocalSet(n),
        I::LocalGet(x),
        I::LocalGet(n),
        f(LN2_HI),
        I::F32Mul,
        I::F32Sub,
        I::LocalGet(n),
        f(LN2_LO),
        I::F32Mul,
        I::F32Sub,
        f(std::f32::consts::LOG2_E),
        I::F32Mul,
        I::LocalSet(p),
        f(terms[0]),
    ];
    for term in &terms[1..] {
        code.extend([I::LocalGet(p), I::F32Mul, f(*term), I::F32Add]);
    }
    code.extend([
        I::LocalSet(poly),
        I::LocalGet(poly),
        // times 2^n as 2^h times 2^(n - h), h half of n, each built in a
        // float's exponent: n reaches 128, one past what an exponent holds.
        I::LocalGet(n),
        I::I32TruncSatF32S,
        I::LocalTee(whole),
        I::I32Const(1),
        I::I32ShrS,
        I::LocalTee(half),
        I::I32Const(127),
        I::I32Add,
        I::I32Const(23),
        I::I32Shl,
        I::F32ReinterpretI32,
        I::F32Mul,
        I::LocalGet(whole),
        I::LocalGet(half),
        I::I32Sub,
        I::I32Const(127),
        I::I32Add,
        I::I32Const(23),
        I::I32Shl,
        I::F32ReinterpretI32,
        I::F32Mul,
        f(f32::MAX),
        I::F32Min,
        I::End,
    ]);
    for i in &code {
        func.instruction(i);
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

#[cfg(test)]
mod tests {
    use super::*;
    use oj_core::abi::Layout;
    use std::time::Instant;
    use wasmtime::{Engine, Instance, Memory, Store, TypedFunc};

    /// The longest block the tests run.
    const MAX_BLOCK: usize = 256;

    /// What a test gives one input for a block.
    enum Given {
        Stream(Vec<f32>),
        Value(f32),
        Events(Vec<(u32, [u32; 3])>),
    }

    /// A node of a compiled kind, run as the host runs it: the same layout
    /// of ports, its state zeroed after them.
    struct Node {
        spec: KindSpec,
        store: Store<()>,
        memory: Memory,
        process: TypedFunc<(i32, i32, i32, f32), ()>,
        layout: Layout,
        state: usize,
        rate: f32,
    }

    /// Whether a module has an import section: a section of id 2.
    fn has_imports(module: &[u8]) -> bool {
        let mut at = 8;
        while at < module.len() {
            let id = module[at];
            at += 1;
            let (mut size, mut shift) = (0usize, 0);
            loop {
                let byte = module[at];
                at += 1;
                size |= ((byte & 0x7f) as usize) << shift;
                shift += 7;
                if byte & 0x80 == 0 {
                    break;
                }
            }
            if id == 2 {
                return true;
            }
            at += size;
        }
        false
    }

    fn node_of(engine: &Engine, manifest: &str, module: &[u8]) -> Node {
        let spec = oj_core::parse_kind(manifest).unwrap();
        assert!(!has_imports(module));
        let module = wasmtime::Module::new(engine, module).unwrap();
        assert_eq!(module.imports().count(), 0);
        let mut store = Store::new(engine, ());
        let instance = Instance::new(&mut store, &module, &[]).unwrap();
        let memory = instance.get_memory(&mut store, "memory").unwrap();
        let bytes = instance
            .get_typed_func::<(), i32>(&mut store, "oj_state_bytes")
            .unwrap()
            .call(&mut store, ())
            .unwrap() as usize;
        let process = instance.get_typed_func(&mut store, "oj_process").unwrap();
        let layout = Layout::new(&spec, memory.data_size(&store), MAX_BLOCK);
        let state = layout.end.next_multiple_of(16);
        let need = state + bytes;
        let pages = need
            .saturating_sub(memory.data_size(&store))
            .div_ceil(65536);
        memory.grow(&mut store, pages as u64).unwrap();
        layout.write_table(memory.data_mut(&mut store), 0);
        Node {
            spec,
            store,
            memory,
            process,
            layout,
            state,
            rate: 48_000.0,
        }
    }

    fn node(manifest: &str, source: &str) -> Node {
        let spec = oj_core::parse_kind(manifest).unwrap();
        let module = compile(&spec, manifest, source).unwrap_or_else(|e| panic!("{e}"));
        node_of(&Engine::default(), manifest, &module)
    }

    impl Node {
        /// Run one block of `frames` with these inputs, in manifest order;
        /// the outputs, a number output as one sample.
        fn block(&mut self, given: &[Given], frames: usize) -> Vec<Vec<f32>> {
            let data = self.memory.data_mut(&mut self.store);
            for (port, given) in given.iter().enumerate() {
                let at = self.layout.ports[port];
                match given {
                    Given::Stream(samples) => {
                        for (i, s) in samples.iter().take(frames).enumerate() {
                            data[at + 4 * i..at + 4 * i + 4].copy_from_slice(&s.to_le_bytes());
                        }
                    }
                    Given::Value(v) => data[at..at + 4].copy_from_slice(&v.to_le_bytes()),
                    Given::Events(events) => {
                        data[at..at + 4].copy_from_slice(&(events.len() as u32).to_le_bytes());
                        for (n, (frame, words)) in events.iter().enumerate() {
                            let e = at + 16 + 16 * n;
                            data[e..e + 4].copy_from_slice(&frame.to_le_bytes());
                            for (w, word) in words.iter().enumerate() {
                                data[e + 4 + 4 * w..e + 8 + 4 * w]
                                    .copy_from_slice(&word.to_le_bytes());
                            }
                        }
                    }
                }
            }
            let call = (
                self.state as i32,
                self.layout.table as i32,
                frames as i32,
                self.rate,
            );
            self.process.call(&mut self.store, call).unwrap();
            let data = self.memory.data(&self.store);
            let ins = self.spec.ins.len();
            (self.spec.outs.iter().enumerate())
                .map(|(o, port)| {
                    let at = self.layout.ports[ins + o];
                    let n = if port.flow == Flow::Stream { frames } else { 1 };
                    (0..n)
                        .map(|i| {
                            f32::from_le_bytes(data[at + 4 * i..at + 4 * i + 4].try_into().unwrap())
                        })
                        .collect()
                })
                .collect()
        }
    }

    const LOWPASS: &str = "kind made.lp\nin audio stream\nin cutoff value default=1000 min=20 max=20000\nout audio stream fail=bypass\n";
    const TONE: &str = "kind made.tone\nin freq value default=440 min=0.01 max=20000\nin level value default=0.5 min=0 max=1\nout audio stream\n";

    /// A sound with something in every band: a saw and a fast square.
    fn test_sound(n: usize) -> Vec<f32> {
        (0..n)
            .map(|i| (i as f32 * 0.013).fract() - 0.5 + if i % 7 < 3 { 0.25 } else { -0.25 })
            .collect()
    }

    #[test]
    fn a_run_for_no_frames_gives_the_numbers_and_moves_nothing_on() {
        // A number only: a clock's rate, say, read before its first tick.
        let mut rate = node("kind made.rate\nout v value\n", "v = 1000\n");
        assert_eq!(rate.block(&[], 0), vec![vec![1000.0]]);
        // A count and a sound: the run for no frames gives the count of a
        // first sample, and the first real sample is still the first.
        let m = "kind made.count\nin audio stream\nout audio stream\nout n value\n";
        let mut count = node(m, "let c = prev(c) + 1\naudio = audio * 0 + c\nn = c\n");
        let sound = Given::Stream(vec![9.0; 4]);
        let data = count.memory.data_mut(&mut count.store);
        let out = count.layout.ports[1];
        data[out..out + 4].copy_from_slice(&(-1.0f32).to_le_bytes());
        assert_eq!(count.block(std::slice::from_ref(&sound), 0)[1], vec![1.0]);
        let data = count.memory.data(&count.store);
        let written = f32::from_le_bytes(data[out..out + 4].try_into().unwrap());
        assert_eq!(written, -1.0, "no stream is written for no frames");
        let ran = count.block(&[sound], 3);
        assert_eq!(ran, vec![vec![1.0, 2.0, 3.0], vec![3.0]]);
    }

    #[test]
    fn a_run_for_no_frames_gives_a_delay_of_less_than_a_sample_its_input() {
        // A delay of 0 reads the sample it was just given: so does the run
        // for no frames, though it writes nothing.
        let m = "kind made.now\nin a value\nout v value\nout w value\n";
        let program = "v = delay(a, 0)\nw = delay(a, 0.5 / sr) + delay(a, 2 / sr)\n";
        let mut now = node(m, program);
        let fresh = node(m, program).block(&[Given::Value(5.0)], 3);
        assert_eq!(now.block(&[Given::Value(1000.0)], 0), [[1000.0], [500.0]]);
        // Nothing moved on: the first real samples are those of a node
        // that never ran for no frames.
        assert_eq!(now.block(&[Given::Value(5.0)], 3), fresh);
        assert_eq!(fresh, [[5.0], [10.0]]);
    }

    #[test]
    fn a_onepole_is_audio_lowpass_sample_for_sample() {
        let mut lp = node(LOWPASS, "audio = onepole(audio, cutoff)\n");
        let input = test_sound(64 * 40);
        // audio.lowpass, as its kind.rs computes it.
        let (mut last, mut worst) = (0.0f32, 0.0f32);
        for block in input.chunks(64) {
            let out = lp.block(&[Given::Stream(block.to_vec()), Given::Value(800.0)], 64);
            let w = 6.283_185_5 * 800.0 / 48_000.0;
            let k = w / (1.0 + w);
            for (x, y) in block.iter().zip(&out[0]) {
                last += k * (x - last);
                worst = worst.max((last - y).abs());
            }
        }
        assert!(worst <= 1e-6, "{worst}");
    }

    #[test]
    fn a_sine_is_audio_sine_sample_for_sample() {
        let mut tone = node(TONE, "audio = sine(freq) * level\n");
        let mut phase = 0.0f32;
        for _ in 0..200 {
            let out = tone.block(&[Given::Value(440.0), Given::Value(0.5)], 128);
            let step = 440.0 / 48_000.0;
            for y in &out[0] {
                // The prelude's sine.
                let x = phase - (phase as i32) as f32;
                let x = if x < 0.0 { x + 1.0 } else { x };
                let s = 2.0 * x - 1.0;
                let v = -4.0 * s * (1.0 - s.abs());
                let want = (0.225 * (v * v.abs() - v) + v) * 0.5;
                assert!((want - y).abs() <= 1e-6, "{want} {y}");
                phase += step;
                if phase >= 1.0 {
                    phase -= (phase as i32) as f32;
                }
            }
        }
    }

    #[test]
    fn a_delay_gives_back_what_it_took_its_time_later() {
        let manifest = "kind made.echo\nin audio stream\nin time value default=0.1 min=0 max=2\nout audio stream\n";
        let mut echo = node(manifest, "audio = delay(audio, time, 2)\n");
        let input = test_sound(48_000);
        let mut out: Vec<f32> = Vec::new();
        for block in input.chunks(100) {
            out.extend(&echo.block(&[Given::Stream(block.to_vec()), Given::Value(0.125)], 100)[0]);
        }
        // 0.125 s at 48 kHz is 6,000 samples.
        assert!(out[..6_000].iter().all(|s| *s == 0.0));
        assert_eq!(&out[6_000..], &input[..input.len() - 6_000]);
        // A time of 0 is the input itself, and a time past the line is held
        // at its end.
        let mut now = node(manifest, "audio = delay(audio, 0)\n");
        let block = test_sound(64);
        assert_eq!(
            now.block(&[Given::Stream(block.clone()), Given::Value(0.0)], 64)[0],
            block
        );
        let mut far = node(manifest, "audio = delay(audio, time, 0.001)\n");
        let out = far.block(&[Given::Stream(block.clone()), Given::Value(5.0)], 64);
        assert!(out[0].iter().all(|s| s.is_finite()));
    }

    #[test]
    fn notes_open_a_gate_at_their_frame_and_triggers_fire_once() {
        let manifest = "kind made.keys\nin notes event note\nin hit event trigger\nout k value\nout g stream\nout h stream\n";
        let source = "k = key(notes)\ng = gate(notes) * vel(notes)\nh = hit\n";
        let mut keys = node(manifest, source);
        let on = |key: u32, velocity: f32| {
            [
                0x4090_0000 | key << 8,
                ((velocity * 65535.0 + 0.5) as u32) << 16,
                0,
            ]
        };
        let off = |key: u32| [0x4080_0000 | key << 8, 0, 0];
        let out = keys.block(
            &[
                Given::Events(vec![(10, on(60, 1.0)), (20, off(61)), (30, off(60))]),
                Given::Events(vec![(5, [0; 3])]),
            ],
            64,
        );
        assert_eq!(out[0], [60.0]);
        assert!(out[1][..10].iter().all(|s| *s == 0.0));
        assert!(
            out[1][10..30].iter().all(|s| *s == 1.0),
            "another key's end leaves it on"
        );
        assert!(out[1][30..].iter().all(|s| *s == 0.0));
        assert_eq!(out[2].iter().filter(|s| **s == 1.0).count(), 1);
        assert_eq!(out[2][5], 1.0);
    }

    #[test]
    fn a_note_ends_only_on_its_own_channel() {
        let manifest = "kind made.keys\nin notes event note\nout g stream\n";
        let mut keys = node(manifest, "g = gate(notes)\n");
        // MIDI 2.0 words: channel 1 is 0x01, channel 2 is 0x02.
        let on = |channel: u32, key: u32| [0x4090_0000 | channel << 16 | key << 8, 0xffff << 16, 0];
        let off = |channel: u32, key: u32| [0x4080_0000 | channel << 16 | key << 8, 0, 0];
        let out = keys.block(
            &[Given::Events(vec![
                (0, on(1, 60)),
                (10, on(2, 60)),
                (20, off(1, 60)),
                (30, off(2, 60)),
            ])],
            40,
        );
        assert!(
            out[0][..30].iter().all(|s| *s > 0.0),
            "the same key ending on another channel leaves it on: {:?}",
            out[0]
        );
        assert!(out[0][30..].iter().all(|s| *s == 0.0));
    }

    #[test]
    fn a_delay_reaches_back_at_most_its_longest_time_at_any_rate() {
        let manifest = "kind made.echo\nin audio stream\nin time value\nout audio stream\n";
        // A delay of at most 1 s, asked for 2: at 48 kHz it gives 1 s.
        let mut echo = node(manifest, "audio = delay(audio, time, 1)\n");
        let mut heard = None;
        for b in 0..1_000usize {
            let block: Vec<f32> = (0..MAX_BLOCK)
                .map(|i| (b == 0 && i == 0) as u8 as f32)
                .collect();
            let out = echo.block(&[Given::Stream(block), Given::Value(2.0)], MAX_BLOCK);
            if let Some(i) = out[0].iter().position(|s| *s != 0.0) {
                heard = Some(b * MAX_BLOCK + i);
                break;
            }
        }
        assert_eq!(heard, Some(48_000), "1 s at 48 kHz");
    }

    #[test]
    fn a_remainder_is_finite_and_less_than_what_it_divides_by() {
        let manifest = "kind made.rem\nin a value\nin b value\nout r value\n";
        let mut rem = node(manifest, "r = a % b\n");
        let mut at = |a: f32, b: f32| rem.block(&[Given::Value(a), Given::Value(b)], 1)[0][0];
        assert_eq!(at(7.0, 3.0), 1.0);
        assert_eq!(at(-7.0, 3.0), -1.0);
        assert_eq!(at(5.5, -2.0), 1.5);
        assert_eq!(at(0.75, 0.25), 0.0);
        // A quotient too large for 32 bits.
        for (a, b) in [(1.0, 1e-40), (3e38, 1e-38), (-1.0, 1e-30), (1e30, 3.0)] {
            let r = at(a, b);
            assert!(r.is_finite() && r.abs() < b.abs(), "{a} % {b} = {r}");
        }
    }

    #[test]
    fn a_remainder_past_its_quotient_limit_is_0() {
        let manifest = "kind made.rem\nin a value\nin b value\nout r value\n";
        let mut rem = node(manifest, "r = a % b\n");
        let mut at = |a: f32, b: f32| rem.block(&[Given::Value(a), Given::Value(b)], 1)[0][0];
        // a / b is about 2.3e15, past 2^29: 0, as the README says, not -4.
        assert_eq!(at(2.970_135_9e16, 13.0), 0.0);
        assert_eq!(at(-2.970_135_9e16, 13.0), 0.0);
        assert_eq!(at(1.0, 1e-40), 0.0);
        assert_eq!(at(7.0, 3.0), 1.0);
        assert_eq!(at(-7.0, 3.0), -1.0);
        assert_eq!(at(7.0, -3.0), 1.0);
        // Just under the limit it is still exact.
        let a = (1u32 << 29) as f32 - 64.0;
        assert_eq!(at(a + 1.0, 1.0), 0.0);
        assert_eq!(at(a * 3.0 + 2.0, 3.0), 2.0);
    }

    #[test]
    #[allow(clippy::disallowed_methods)] // std's maths to check against, not to make sound.
    fn exp_reaches_the_largest_number_and_stays_there() {
        let manifest = "kind made.exp\nin x value\nout e value\n";
        let mut exp = node(manifest, "e = exp(x)\n");
        let mut at = |x: f32| exp.block(&[Given::Value(x)], 1)[0][0];
        for x in [85.0f32, 88.0, 88.5, 88.7] {
            let want = (x as f64).exp();
            let got = at(x) as f64;
            assert!(
                ((got - want) / want).abs() < 2e-6,
                "exp({x}) = {got}, not {want}"
            );
        }
        assert_eq!(at(88.73), f32::MAX);
        assert_eq!(at(1_000.0), f32::MAX);
        assert!(at(-1_000.0) >= 0.0 && at(-1_000.0) < 1e-37);
    }

    #[test]
    fn prev_feeds_back_one_sample_and_a_number_output_gives_the_last() {
        let manifest = "kind made.count\nout n value\nout c stream\n";
        let mut count = node(
            manifest,
            "let c0 = prev(c0) + 1\nn = c0\nc = select(c0 < 1.5, 1, 0)\n",
        );
        let out = count.block(&[], 10);
        assert_eq!(out[0], [10.0]);
        assert_eq!(out[1], [1.0, 0., 0., 0., 0., 0., 0., 0., 0., 0.]);
        assert_eq!(count.block(&[], 5)[0], [15.0]);
    }

    #[test]
    #[allow(clippy::disallowed_methods)] // std's maths to check against, not to make sound.
    fn the_maths_is_close_to_the_true_functions() {
        let manifest = "kind made.maths\nin x value default=0 min=-50 max=50\nout t value\nout e value\nout s value\nout c value\nout m value\nout r value\n";
        let mut maths = node(
            manifest,
            "t = tanh(x)\ne = exp(x)\ns = sin(x)\nc = cos(x)\nm = mtof(x + 69)\nr = x % 3\n",
        );
        for i in -400..=400 {
            let x = i as f32 / 40.0;
            let out = maths.block(&[Given::Value(x)], 1);
            let near = |got: f32, want: f32, by: f32| {
                assert!(
                    (got - want).abs() <= by * want.abs().max(1.0),
                    "{x}: {got} for {want}"
                )
            };
            near(out[0][0], x.tanh(), 2e-6);
            near(out[1][0], x.exp(), 2e-6);
            // The prelude's sine is a parabola pair: within 0.1%.
            near(out[2][0], x.sin(), 1.2e-3);
            near(out[3][0], x.cos(), 1.2e-3);
            near(out[4][0], 440.0 * (x / 12.0).exp2(), 2e-6);
            near(out[5][0], x % 3.0, 1e-6);
        }
    }

    #[test]
    #[allow(clippy::disallowed_methods)] // A test tone, not a sound a kind makes.
    fn the_filters_pass_what_they_say_and_stay_bounded() {
        let manifest = "kind made.eq\nin audio stream\nout low stream\nout high stream\nout band stream\nout smooth stream\nout noise stream\nout env stream\n";
        let source = "low = lowpass(audio, 500, 0.707)\nhigh = highpass(audio, 5000, 0.707)\nband = bandpass(audio, 1000, 2)\nsmooth = smooth(audio, 0.01)\nnoise = noise(3)\nenv = env(audio > 0, 0.001, 0.01)\n";
        let mut eq = node(manifest, source);
        let mut level = |hz: f32, out: usize| {
            let mut most = 0.0f32;
            for b in 0..60 {
                let block: Vec<f32> = (0..128)
                    .map(|i| ((b * 128 + i) as f32 * hz / 48_000.0 * std::f32::consts::TAU).sin())
                    .collect();
                let got = eq.block(&[Given::Stream(block)], 128);
                if b > 30 {
                    most = got[out].iter().fold(most, |m, s| m.max(s.abs()));
                }
            }
            most
        };
        assert!(level(100.0, 0) > 0.9 && level(5_000.0, 0) < 0.05);
        assert!(level(15_000.0, 1) > 0.9 && level(200.0, 1) < 0.05);
        assert!(level(1_000.0, 2) > 0.9 && level(100.0, 2) < 0.1);
        let out = eq.block(&[Given::Stream(vec![f32::NAN; 128])], 128);
        let out2 = eq.block(&[Given::Stream(vec![0.0; 128])], 128);
        // A NaN that came in does not stay in a filter's state.
        assert!(
            out2[0]
                .iter()
                .chain(&out2[1])
                .chain(&out2[3])
                .all(|s| s.is_finite()),
            "{out:?}"
        );
        assert!(out2[4].iter().all(|s| (-1.0..1.0).contains(s)));
        assert!(out2[4].iter().any(|s| *s != out2[4][0]));
    }

    #[test]
    fn the_examples_in_the_skill_compile_and_sound() {
        let skill = include_str!("../../SKILL.md");
        let wobble = "kind made.wobble\nin audio stream\nin rate value default=2 min=0.1 max=20\nin depth value default=0.5 min=0 max=1\nout audio stream fail=bypass\n";
        let blip = "kind made.blip\nin notes event note\nout audio stream\n";
        let program = |name: &str| -> String {
            let start = skill.find(&format!("# kinds/{name}/kind.sig")).unwrap();
            let block = &skill[start..];
            block[..block.find("```").unwrap()].to_string()
        };
        let mut wobble = node(wobble, &program("made.wobble"));
        let out = wobble.block(
            &[
                Given::Stream(test_sound(128)),
                Given::Value(2.0),
                Given::Value(0.5),
            ],
            128,
        );
        assert!(out[0].iter().any(|s| s.abs() > 0.01));
        let mut blip = node(blip, &program("made.blip"));
        let on = [0x4090_4500, 0xffff_0000, 0];
        let out = blip.block(&[Given::Events(vec![(0, on)])], 256);
        assert!(out[0].iter().any(|s| s.abs() > 0.1));
    }

    /// Where and why a program is refused.
    fn refused(manifest: &str, source: &str) -> String {
        let spec = oj_core::parse_kind(manifest).unwrap();
        compile(&spec, manifest, source).unwrap_err()
    }

    #[test]
    fn every_refusal_names_its_line_and_column_in_one_sentence() {
        let m = "kind made.x\nin audio stream\nin v value\nin n event note\nout audio stream\n";
        let cases: &[(&str, &str, &str)] = &[
            (
                "audio = audio @ 2\n",
                "line 1, column 15",
                "'@' is not part of kind.sig",
            ),
            (
                "audio = wobble(audio)\n",
                "line 1, column 9",
                "'wobble' is not a function",
            ),
            (
                "let a = 1\nlet a = 2\naudio = a\n",
                "line 2, column 5",
                "already bound",
            ),
            (
                "let v = 1\naudio = v\n",
                "line 1, column 5",
                "is a port of kind.oj",
            ),
            (
                "audio = nothing\n",
                "line 1, column 9",
                "there is no 'nothing'",
            ),
            (
                "\n\nlet a = 1\n",
                "line 3, column 1",
                "'audio' is never set",
            ),
            (
                "audio = 1\naudio = 2\n",
                "line 2, column 1",
                "set already, on line 1",
            ),
            (
                "v = 1\naudio = 0\n",
                "line 1, column 1",
                "'v' is an input, and only an output is set",
            ),
            (
                "let q = 1\nq = 2\naudio = 0\n",
                "line 2, column 1",
                "'q' is a binding",
            ),
            ("x = 1\n", "line 1, column 1", "there is no output 'x'"),
            (
                "audio = sine(1, 2)\n",
                "line 1, column 9",
                "sine takes (hz), not 2 arguments",
            ),
            (
                "audio = (1 + 2\n",
                "line 1, column 15",
                "to close the bracket",
            ),
            (
                "audio = 1 +\n",
                "line 1, column 12",
                "a number, a name or '(' comes here",
            ),
            ("audio = 1 2\n", "line 1, column 11", "cannot come here"),
            ("audio = n\n", "line 1, column 9", "is a note input"),
            (
                "audio = key(v)\n",
                "line 1, column 13",
                "reads a note input",
            ),
            (
                "audio = prev(1 + 1)\n",
                "line 1, column 14",
                "prev takes a name",
            ),
            (
                "audio = prev(zz)\n",
                "line 1, column 14",
                "there is no 'zz'",
            ),
            (
                "let y = audio\naudio = y\nlet z = audio + y\nlet w = z * audio_\n",
                "line 4, column 13",
                "there is no 'audio_'",
            ),
            (
                "audio = delay(audio, 1, 20)\n",
                "line 1, column 25",
                "at most 10",
            ),
            (
                "audio = delay(audio, 1, v)\n",
                "line 1, column 25",
                "a number of seconds written here",
            ),
            (
                "audio = delay(audio, 1, 6) + delay(audio, 1, 6)\n",
                "line 1, column 30",
                "at most 10 seconds together",
            ),
            (
                "audio = noise(v)\n",
                "line 1, column 15",
                "seed as a number",
            ),
            (
                "audio = 1e99\n",
                "line 1, column 9",
                "'1e99' is not a number",
            ),
            ("let let = 1\n", "line 1, column 5", "word of the language"),
            ("audio + 1\n", "line 1, column 7", "a line is"),
            ("= 1\n", "line 1, column 1", "a line starts with"),
            (
                "audio = audio\n  audio = 1\n",
                "line 2, column 3",
                "set already",
            ),
        ];
        for (source, at, why) in cases {
            let said = refused(m, source);
            assert!(
                said.starts_with(&format!("kind.sig {at}: ")),
                "{source:?}: {said}"
            );
            assert!(said.contains(why), "{source:?}: {said}");
            assert!(!said.contains('\n'), "{said}");
        }
        // Too deep.
        let deep = format!("audio = {}1{}\n", "(".repeat(300), ")".repeat(300));
        assert!(
            refused(m, &deep).contains("nests more than"),
            "{}",
            refused(m, &deep)
        );
        let long = format!("audio = 1{}\n", " + 1".repeat(300));
        assert!(refused(m, &long).contains("nests more than"));
        let minus = format!("audio = {}1\n", "-".repeat(300));
        assert!(refused(m, &minus).contains("nests more than"));
        // A chain in brackets, then a chain after them: the tree is as high
        // as both together, whatever each looked like alone.
        let split = format!("audio = (1{}){}\n", " + 1".repeat(150), " + 1".repeat(150));
        assert!(
            refused(m, &split).contains("nests more than"),
            "{}",
            refused(m, &split)
        );
        let stacked = format!(
            "audio = {}1{}\n",
            "(".repeat(40),
            format!("{})", " + 1".repeat(150)).repeat(40)
        );
        assert!(refused(m, &stacked).contains("nests more than"));
        // At the limit it is still a program.
        let most = format!("audio = (1{}){}\n", " + 1".repeat(100), " + 1".repeat(99));
        let spec = oj_core::parse_kind(m).unwrap();
        let made = compile(&spec, m, &most);
        assert!(made.is_ok(), "{:?}", made.err());
        // Too long a text, and too much for each sample.
        let big = format!("audio = 0\n{}", "# a comment line\n".repeat(5_000));
        let said = refused(m, &big);
        assert!(
            said.contains("longer than the 64 KiB") && said.contains("line 3856,"),
            "{said}"
        );
        let busy: String = (0..400)
            .map(|i| format!("let t{i} = tanh(audio)\n"))
            .collect();
        let said = refused(m, &(busy + "audio = 0\n"));
        assert!(said.contains("does more for each sample"), "{said}");
    }

    #[test]
    fn a_manifest_a_program_cannot_serve_is_refused_at_its_line() {
        let cases: &[(&str, &str)] = &[
            (
                "kind made.x\nout a stream\nlimit time 1\n",
                "kind.oj line 3: a kind.sig kind has no 'limit' lines",
            ),
            (
                "kind made.x\nout a stream\nlimit memory 10\n",
                "kind.oj line 3: a kind.sig kind has no 'limit' lines",
            ),
            (
                "kind made.x\nclock own\nout a value\n",
                "kind.oj line 2: a kind.sig kind runs on the patch's clock",
            ),
            (
                "kind made.x\nin t value text\nout a stream\n",
                "kind.oj line 2: kind.sig reads and writes",
            ),
            (
                "kind made.x\nin p value picture\nout a stream\n",
                "kind.oj line 2:",
            ),
            ("kind made.x\nout e event trigger\n", "kind.oj line 2:"),
            (
                "kind made.x\nin a stream formats=2\nout b stream\n",
                "kind.oj line 2:",
            ),
            (
                "kind made.x\nin c value colour\nout b stream\n",
                "kind.oj line 2:",
            ),
        ];
        for (manifest, want) in cases {
            let said = refused(manifest, "a = 0\n");
            assert!(said.starts_with(want), "{manifest:?}: {said}");
        }
    }

    /// A small random number source, so the test needs no crate.
    struct Dice(u64);

    impl Dice {
        fn next(&mut self) -> u64 {
            self.0 ^= self.0 << 13;
            self.0 ^= self.0 >> 7;
            self.0 ^= self.0 << 17;
            self.0
        }
        fn below(&mut self, n: usize) -> usize {
            (self.next() % n as u64) as usize
        }
        fn pick<'a>(&mut self, of: &[&'a str]) -> &'a str {
            of[self.below(of.len())]
        }
    }

    const FUZZ: &str = "kind made.fuzz\nin x stream\nin v value default=1 min=-100 max=100\nin t event trigger\nin n event note\nout y stream\nout z value\n";

    const WORDS: &[&str] = &[
        "x", "v", "t", "n", "y", "z", "a", "b", "let", "pi", "tau", "sr", "0", "1", "0.5", "-3",
        "1e30", "1e-30", "440", "48000", "(", ")", ",", "=", "+", "-", "*", "/", "%", "<", ">=",
        "==", "!=", "\n", ";", "#", "@", "..", "1e", "3.4.5", "é",
    ];

    #[test]
    fn random_token_streams_never_panic_the_compiler() {
        let spec = oj_core::parse_kind(FUZZ).unwrap();
        let mut dice = Dice(0x5eed_1234_abcd_0001);
        let names: Vec<&str> = FUNCTIONS.iter().map(|(n, _)| *n).collect();
        let engine = Engine::default();
        let mut compiled = 0;
        for _ in 0..30_000 {
            let n = 1 + dice.below(40);
            // Half start as a program that sets both outputs, so that
            // more of them get as far as making a module.
            let mut text = match dice.below(2) {
                0 => String::from("y = x\nz = "),
                _ => String::new(),
            };
            for _ in 0..n {
                let word = match dice.below(5) {
                    0 => dice.pick(&names),
                    _ => dice.pick(WORDS),
                };
                text.push_str(word);
                text.push(' ');
            }
            if let Ok(module) = compile(&spec, FUZZ, &text) {
                assert!(
                    wasmtime::Module::validate(&engine, &module).is_ok(),
                    "{text}"
                );
                assert!(!has_imports(&module), "{text}");
                compiled += 1;
            }
        }
        // Most streams are not programs; the test is that none panics.
        eprintln!("{compiled} of 30000 random streams compiled");
    }

    /// A random expression of at most `depth` levels over the fuzz kind's
    /// inputs and the names bound so far.
    fn expression(dice: &mut Dice, depth: u32, bound: &[String]) -> String {
        let leaf = |dice: &mut Dice| -> String {
            match dice.below(4) {
                0 => dice.pick(&["x", "v", "t", "sr", "pi"]).to_string(),
                1 if !bound.is_empty() => bound[dice.below(bound.len())].clone(),
                _ => dice
                    .pick(&["0", "1", "0.25", "-2", "1e30", "-1e-30", "440", "0.001"])
                    .to_string(),
            }
        };
        if depth == 0 || dice.below(4) == 0 {
            return leaf(dice);
        }
        let sub = |dice: &mut Dice| expression(dice, depth - 1, bound);
        match dice.below(6) {
            0 | 1 => {
                let op = dice.pick(&["+", "-", "*", "/", "%", "<", ">=", "==", "!="]);
                format!("({} {op} {})", sub(dice), sub(dice))
            }
            2 => format!("-{}", sub(dice)),
            _ => {
                let (name, args) = FUNCTIONS[dice.below(FUNCTIONS.len())];
                let count = args.split(',').count();
                let args: Vec<String> = match name {
                    "noise" => vec![dice.pick(&["", "7", "-1"]).to_string()],
                    "prev" => vec![dice.pick(&["y", "z", "x", "a0", "a1"]).to_string()],
                    "key" | "gate" | "vel" => vec!["n".to_string()],
                    "delay" => vec![
                        sub(dice),
                        sub(dice),
                        dice.pick(&["0.01", "1", "0.5"]).to_string(),
                    ],
                    _ => (0..count).map(|_| sub(dice)).collect(),
                };
                format!("{name}({})", args.join(", "))
            }
        }
    }

    #[test]
    fn random_programs_compile_to_modules_that_validate_import_nothing_and_never_trap() {
        let spec = oj_core::parse_kind(FUZZ).unwrap();
        let engine = Engine::default();
        let mut dice = Dice(0x0dd_ba11_cafe_f00d);
        let wild = [
            f32::NAN,
            f32::INFINITY,
            f32::NEG_INFINITY,
            f32::MAX,
            1e-40,
            -1e30,
            0.0,
            1.0,
        ];
        let (mut ran, mut refused) = (0, 0);
        for _ in 0..250 {
            let mut bound = Vec::new();
            let mut text = String::new();
            for i in 0..dice.below(4) {
                let e = expression(&mut dice, 4, &bound);
                text.push_str(&format!("let a{i} = {e}\n"));
                bound.push(format!("a{i}"));
            }
            text.push_str(&format!("y = {}\n", expression(&mut dice, 4, &bound)));
            text.push_str(&format!("z = {}\n", expression(&mut dice, 3, &bound)));
            let module = match compile(&spec, FUZZ, &text) {
                Ok(module) => module,
                Err(e) => {
                    // A random program may still be refused (prev of a name
                    // not bound, too many delays), always with a place.
                    assert!(e.starts_with("kind.sig line "), "{e}");
                    refused += 1;
                    continue;
                }
            };
            let mut node = node_of(&engine, FUZZ, &module);
            for block in 0..3 {
                let samples: Vec<f32> = (0..MAX_BLOCK)
                    .map(|i| wild[(i + block) % wild.len()])
                    .collect();
                let events = vec![
                    (3, [0x4090_3c00, 0xffff_0000, 0]),
                    (9000, [0x4080_3c00, 0, 0]),
                ];
                node.block(
                    &[
                        Given::Stream(samples),
                        Given::Value(wild[block % wild.len()]),
                        Given::Events(vec![(1, [0; 3]), (2, [0; 3])]),
                        Given::Events(events),
                    ],
                    [MAX_BLOCK, 1, 0][block],
                );
            }
            ran += 1;
        }
        assert!(ran > 100, "{ran} ran, {refused} refused");
    }

    /// The most `line`s (each with `{i}` for its number) a program holds
    /// within the cost cap, and that program.
    fn fullest(manifest: &str, line: &str, last: &str) -> (usize, String) {
        let spec = oj_core::parse_kind(manifest).unwrap();
        let program = |n: usize| -> String {
            let mut text: String = (0..n)
                .map(|i| line.replace("{i}", &i.to_string()) + "\n")
                .collect();
            text.push_str(&last.replace("{n}", &n.saturating_sub(1).to_string()));
            text
        };
        let (mut low, mut high) = (1, 4_000);
        while low + 1 < high {
            let mid = (low + high) / 2;
            match compile(&spec, manifest, &program(mid)) {
                Ok(_) => low = mid,
                Err(e)
                    if e.contains("does more for each sample")
                        || e.contains("seconds together")
                        || e.contains("longer than") =>
                {
                    high = mid
                }
                Err(e) => panic!("{e}"),
            }
        }
        (low, program(low))
    }

    #[test]
    fn a_program_at_the_cost_cap_runs_well_inside_a_block() {
        let manifest = "kind made.heavy\nin audio stream\nin v value default=1 min=0 max=10\nout audio stream\n";
        let worst = [
            ("let a{i} = tanh(audio + {i})", "audio = a{n}\n"),
            (
                "let a{i} = lowpass(audio, 300 + {i}, 0.7)",
                "audio = a{n}\n",
            ),
            ("let a{i} = delay(audio, v * 0.1, 0.1)", "audio = a{n}\n"),
            ("let a{i} = sine(440 + {i}) * noise({i})", "audio = a{n}\n"),
            (
                "let a{i} = mtof(audio) % 3 + exp(audio) / (sin(v) + cos(v))",
                "audio = a{n}\n",
            ),
        ];
        let frames = 128;
        // The time of one block at 48 kHz.
        let budget = frames as f64 / 48_000.0;
        let engine = Engine::default();
        for (line, last) in worst {
            let (count, program) = fullest(manifest, line, last);
            let spec = oj_core::parse_kind(manifest).unwrap();
            let module = compile(&spec, manifest, &program).unwrap();
            let mut node = node_of(&engine, manifest, &module);
            let input = test_sound(frames);
            let mut times = Vec::new();
            for _ in 0..40 {
                let started = Instant::now();
                node.block(&[Given::Stream(input.clone()), Given::Value(3.0)], frames);
                times.push(started.elapsed().as_secs_f64());
            }
            times.sort_by(f64::total_cmp);
            let median = times[times.len() / 2];
            eprintln!(
                "{count} x '{line}': {:.3} ms a block of {frames} ({:.0}% of its time)",
                median * 1e3,
                100.0 * median / budget
            );
            assert!(
                median < budget / 2.0,
                "{line}: {median} s for a block of {budget} s"
            );
        }
    }
}
