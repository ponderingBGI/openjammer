//! `kind.sig`: a small signal language that `oj` compiles itself, straight to
//! a kind's WebAssembly module, with no compiler to install and no process
//! to start.
//!
//! A program is a list of lines, each `let <name> = <expression>` or
//! `<output> = <expression>`, run once for every sample. An expression reads
//! the kind's inputs by their names in `kind.oj`, the names bound above it,
//! numbers, `pi`, `tau` and `sr` (the sample rate), and calls the functions
//! of [`FUNCTIONS`]. Besides those lines a program has `const` numbers, `var`
//! names it may set again, tables of numbers it keeps (`let t = table(N)`,
//! read and written as `t[i]`), loops `for i in A..B { ... }` whose bounds
//! are known when it is compiled, and `once { ... }` blocks that run at a
//! node's first sample. It has no recursion, no loop whose count is decided
//! as it plays and no memory of its own beyond its tables and the state of
//! its stateful calls, so every sample takes a time known when it is
//! compiled: the program is refused when that time is more than [`MAX_COST`]
//! steps (its loops, which multiply when nested, at most [`MAX_PASSES`]
//! passes), its `once` blocks more than [`MAX_ONCE_COST`] steps, its text
//! longer than [`MAX_SOURCE`], its delay lines longer than
//! [`MAX_DELAY_SECONDS`] together or its tables larger than [`MAX_TABLE`]
//! numbers together.
//!
//! The module it makes is an ordinary kind: it imports nothing, exports
//! `memory`, `oj_state_bytes`, `oj_process` and `oj_kept` (its `once`
//! blocks run again on a state another module left), and keeps everything it
//! remembers in its node's state, which the host lays out and zeroes. Its
//! block loop calls nothing that allocates: it reads and writes the ports
//! and its state, and nothing else; a table's index is wrapped into the
//! table, so no read or write leaves it.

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

/// The most passes of its loops one sample may take, all its loops together:
/// a loop inside another runs its passes for each pass of the outer one.
/// Checked on the loops' bounds alone, before their bodies are looked at, so
/// that a loop far too long is refused at its `for` with its count. A pass
/// costs at least its count and test, about ten steps, so [`MAX_COST`] ends
/// a program near 600 passes of an empty loop: this cap is the plain bound
/// a reader can check by hand, and the steps the true one. The outer loop's
/// passes count too: 64 passes of a loop of 63 are 4096, and 64 by 64 is
/// 4160, refused.
pub const MAX_PASSES: u64 = 4096;

/// The most steps the `once` blocks of a program may take together: the
/// steps of about 83 samples at [`MAX_COST`], run at a node's first sample
/// only, to fill tables (see the test
/// `a_program_at_the_loop_caps_runs_well_inside_a_written_kinds_time`).
pub const MAX_ONCE_COST: u64 = 500_000;

/// The most passes of loops the `once` blocks may take together.
pub const MAX_ONCE_PASSES: u64 = 65_536;

/// The most numbers the tables of one node may hold together: 1 MiB.
pub const MAX_TABLE: u64 = 262_144;

/// The deepest loops and `once` blocks may nest.
const MAX_BLOCKS: u32 = 8;

/// The most seconds of delay line one node may hold, all its `delay` calls
/// together. Each line is sized for [`MAX_RATE`].
pub const MAX_DELAY_SECONDS: f32 = 10.0;

/// The highest sample rate a delay line is sized for.
const MAX_RATE: f32 = 192_000.0;

/// The deepest an expression may nest.
const MAX_DEPTH: u32 = 200;

/// What the cache key of a compiled kind holds besides its files: a change
/// to the code this compiler makes changes it, so old modules are not taken.
pub const WRAPPER: &str = "kind.sig, compiled by oj: sig 2";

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
    let gen = Gen::new(spec);
    let module = gen.program(&program).map_err(|e| e.to_string())?;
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
                    "{at}: kind.sig names its ports with letters, digits and _, and not a word \
                     of the language ('let', 'var', 'const', 'for', 'in', 'once', 'pi', 'tau', \
                     'sr'), so '{}' cannot be one of its ports",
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
    matches!(
        word,
        "let" | "var" | "const" | "for" | "in" | "once" | "pi" | "tau" | "sr"
    )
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
    "<=", ">=", "==", "!=", "+=", "..", "<", ">", "+", "-", "*", "/", "%", "(", ")", "[", "]", "{",
    "}", ",", "=", ";",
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
        if c.is_ascii_digit() || (c == '.' && !source[i..].starts_with("..")) {
            let start = i;
            let mut end = i;
            let mut last = ' ';
            while let Some(&(j, d)) = chars.peek() {
                // `0..8`: the number ends where a range starts.
                if d == '.' && source[j..].starts_with("..") {
                    break;
                }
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
            "(" | "[" => depth += 1,
            ")" | "]" => depth = depth.saturating_sub(1),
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
    /// A place of a table: `t[i]`.
    Index(String, Box<Node>),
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
            Expr::Neg(inner) | Expr::Index(_, inner) => inner.height,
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
    /// `let <name> = <expr>`, and `let <name> = table(N)`.
    Let(String, Node, Pos),
    /// `<name> = <expr>`, or `<name> += <expr>` when it adds: an output,
    /// or a `var`.
    Set(String, bool, Node, Pos),
    /// `const <name> = <expr>`.
    Const(String, Node, Pos),
    /// `var <name> = <expr>`.
    Var(String, Node, Pos),
    /// `<table>[<index>] = <expr>`, or `+=`.
    Write(String, Node, bool, Node, Pos),
    /// `for <name> in <from>..<to> { ... }`.
    For(String, Node, Node, Vec<Stmt>, Pos),
    /// `once { ... }`.
    Once(Vec<Stmt>, Pos),
}

impl Stmt {
    fn pos(&self) -> Pos {
        match self {
            Stmt::Let(_, _, p)
            | Stmt::Set(_, _, _, p)
            | Stmt::Const(_, _, p)
            | Stmt::Var(_, _, p)
            | Stmt::Write(_, _, _, _, p)
            | Stmt::For(_, _, _, _, p)
            | Stmt::Once(_, p) => *p,
        }
    }
}

struct Parser {
    toks: Vec<(Tok, Pos)>,
    at: usize,
    depth: u32,
    /// How deep the loops and `once` blocks being read are.
    blocks: u32,
}

fn parse(source: &str) -> Result<Vec<Stmt>, Error> {
    let mut p = Parser {
        toks: lex(source)?,
        at: 0,
        depth: 0,
        blocks: 0,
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

    /// The name after `word`, which may not be a word of the language.
    fn new_name(&mut self, word: &str) -> Result<(String, Pos), Error> {
        let (name, at) = self.next();
        let Tok::Name(name) = name else {
            return fail(
                at,
                format!("a name comes after '{word}', not {}", said(&name)),
            );
        };
        if is_reserved(&name) {
            return fail(
                at,
                format!("'{name}' is a word of the language and cannot be bound"),
            );
        }
        Ok((name, at))
    }

    /// `=`, or `+=`: whether it adds.
    fn assign(&mut self, what: &str) -> Result<bool, Error> {
        match self.next() {
            (Tok::Op("="), _) => Ok(false),
            (Tok::Op("+="), _) => Ok(true),
            (tok, pos) => fail(pos, format!("{what} '=' comes here, not {}", said(&tok))),
        }
    }

    /// The statements of a block, from its `{` to its `}`.
    fn block(&mut self, opened: Pos) -> Result<Vec<Stmt>, Error> {
        self.expect("{", "the block starts on the same line:")?;
        self.blocks += 1;
        if self.blocks > MAX_BLOCKS {
            return fail(
                opened,
                format!("loops and once blocks nest at most {MAX_BLOCKS} deep"),
            );
        }
        let mut out = Vec::new();
        loop {
            while self.at < self.toks.len() && *self.peek() == Tok::End {
                self.at += 1;
            }
            if self.at >= self.toks.len() {
                return fail(opened, "the block opened here is never closed with '}'");
            }
            if *self.peek() == Tok::Op("}") {
                self.at += 1;
                break;
            }
            out.push(self.statement()?);
            match self.peek() {
                Tok::End | Tok::Op("}") => {}
                tok => {
                    return fail(
                        self.pos(),
                        format!("{} cannot come here: a line holds one statement", said(tok)),
                    )
                }
            }
        }
        self.blocks -= 1;
        Ok(out)
    }

    fn statement(&mut self) -> Result<Stmt, Error> {
        let (tok, pos) = self.next();
        match tok {
            Tok::Name(word) if word == "let" || word == "const" || word == "var" => {
                let (name, at) = self.new_name(&word)?;
                self.expect("=", "after the name,")?;
                let value = self.expr()?;
                Ok(match word.as_str() {
                    "let" => Stmt::Let(name, value, at),
                    "const" => Stmt::Const(name, value, at),
                    _ => Stmt::Var(name, value, at),
                })
            }
            Tok::Name(word) if word == "for" => {
                let (name, at) = self.new_name("for")?;
                match self.next() {
                    (Tok::Name(word), _) if word == "in" => {}
                    (tok, pos) => {
                        return fail(
                            pos,
                            format!(
                                "a loop is 'for {name} in <from>..<to> {{', so 'in' comes here, \
                                 not {}",
                                said(&tok)
                            ),
                        )
                    }
                }
                let from = self.sum()?;
                self.expect("..", "a loop's bounds are '<from>..<to>', so")?;
                let to = self.sum()?;
                let body = self.block(pos)?;
                Ok(Stmt::For(name, from, to, body, at))
            }
            Tok::Name(word) if word == "once" => Ok(Stmt::Once(self.block(pos)?, pos)),
            Tok::Name(name) if *self.peek() == Tok::Op("[") => {
                let open = self.pos();
                self.at += 1;
                self.deeper(open)?;
                let index = self.expr()?;
                self.expect("]", "to close the index,")?;
                self.depth -= 1;
                let adds = self.assign("after a table's place,")?;
                Ok(Stmt::Write(name, index, adds, self.expr()?, pos))
            }
            Tok::Name(name) => {
                let adds = self.assign("a line is 'let <name> = ...' or '<output> = ...', so")?;
                Ok(Stmt::Set(name, adds, self.expr()?, pos))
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
            Tok::Name(name) if *self.peek() == Tok::Op("[") => {
                self.at += 1;
                self.deeper(pos)?;
                let index = self.expr()?;
                self.expect("]", "to close the index,")?;
                self.depth -= 1;
                Node::new(Expr::Index(name, Box::new(index)), pos)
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
const F_KEPT: u32 = 5;

/// What the helpers cost, counted at their length.
const COST_TURNS: u64 = 24;
const COST_EXP: u64 = 57;
const COST_TANH: u64 = 18 + COST_EXP;

/// Past this quotient a remainder is 0: see [`fold::remainder`].
const REM_LIMIT: f64 = (1u64 << 29) as f64;

/// What the operators give when a program runs, worked out in Rust: a const
/// is folded with these, so it is the number its expression gives at a
/// sample, bit for bit. Each is the wasm instruction [`Gen::expr`] emits
/// for it, and IEEE: `+ - * /` and comparisons are Rust's own; `%`, `min`
/// and `max` are written out, as Rust's differ from wasm's.
mod fold {
    use super::REM_LIMIT;

    /// The binary operators of kind.sig, for the test that runs them all.
    #[cfg(test)]
    pub const BINARY: &[&str] = &["+", "-", "*", "/", "%", "<", ">", "<=", ">=", "==", "!="];

    pub fn binary(op: &str, a: f32, b: f32) -> f32 {
        let truth = |t: bool| if t { 1.0 } else { 0.0 };
        match op {
            "+" => a + b,
            "-" => a - b,
            "*" => a * b,
            "/" => a / b,
            "%" => remainder(a, b),
            "<" => truth(a < b),
            ">" => truth(a > b),
            "<=" => truth(a <= b),
            ">=" => truth(a >= b),
            "==" => truth(a == b),
            _ => truth(a != b),
        }
    }

    /// `a - b * trunc(a / b)` in 64 bits, as the program does it: 0 when
    /// the quotient is 2^29 or more (or not a number, as for `a % 0`) and
    /// when what is left is not less than `b`.
    pub fn remainder(a: f32, b: f32) -> f32 {
        let (x, y) = (a as f64, b as f64);
        let q = x / y;
        let r = x - q.trunc() * y;
        let kept = r.abs() < y.abs() && q.abs() < REM_LIMIT;
        (if kept { r } else { 0.0 }) as f32
    }

    /// wasm's `f32.min`: not a number if either is, and -0 below 0.
    pub fn min(a: f32, b: f32) -> f32 {
        if a.is_nan() || b.is_nan() {
            f32::NAN
        } else if a == b {
            if a.is_sign_negative() {
                a
            } else {
                b
            }
        } else if a < b {
            a
        } else {
            b
        }
    }

    /// wasm's `f32.max`: not a number if either is, and 0 above -0.
    pub fn max(a: f32, b: f32) -> f32 {
        if a.is_nan() || b.is_nan() {
            f32::NAN
        } else if a == b {
            if a.is_sign_positive() {
                a
            } else {
                b
            }
        } else if a > b {
            a
        } else {
            b
        }
    }

    pub fn neg(a: f32) -> f32 {
        -a
    }

    pub fn floor(a: f32) -> f32 {
        a.floor()
    }

    pub fn abs(a: f32) -> f32 {
        a.abs()
    }
}

/// The stateful calls: each keeps a state of its own for the place it is
/// called from, so none is called inside a loop or a `once` block.
const STATEFUL: &[&str] = &[
    "phasor", "sine", "noise", "onepole", "smooth", "biquad", "lowpass", "highpass", "bandpass",
    "delay", "env", "prev",
];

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
    /// A `var`: a value in a local that may be set again.
    Mut(u32),
    /// A `const`: a number known when the program is compiled.
    Const(f32),
    /// A table: its numbers in the state from this offset, and how many.
    Table(u64, u32),
    /// A loop's count: in this i32 local, from `.1` to below `.2`.
    Count(u32, i32, i32),
}

/// An output: the local of its buffer's address, the local of its value,
/// whether it is a stream, and where it was set.
type Out = (u32, u32, bool, Option<Pos>);

struct Gen<'a> {
    spec: &'a KindSpec,
    locals: Vec<ValType>,
    code: Vec<I<'static>>,
    /// The steps of one sample so far; while a `once` block is made, its
    /// steps too, which are taken out of it at its end.
    cost: u64,
    state: u64,
    delay_seconds: f32,
    outs: Vec<Out>,
    /// How deep in loops and `once` blocks the code being made is.
    blocks: u32,
    /// Whether it is in a `once` block.
    once: bool,
    /// The passes each pass of the code being made stands for: the product
    /// of the counts of the loops around it.
    times: u64,
    /// The passes of the loops of a sample so far, and of the `once` blocks.
    passes: u64,
    once_passes: u64,
    /// The steps of the `once` blocks so far.
    once_cost: u64,
    /// The numbers of the tables so far.
    table: u64,
    /// Where each `once` block notes in the state that it ran: 1 once it
    /// ran. `oj_kept` sets them back to 0 when the host gives a node the
    /// state another module left, so the block runs again under this one.
    flags: Vec<u64>,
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
            outs: Vec::new(),
            blocks: 0,
            once: false,
            times: 1,
            passes: 0,
            once_passes: 0,
            once_cost: 0,
            table: 0,
            flags: Vec::new(),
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

    /// Count `steps` more for each sample, held at the largest count: a
    /// loop that never runs counts its body's loops, which may multiply
    /// past any number, and then leaves them out.
    fn spend(&mut self, steps: u64) {
        self.cost = self.cost.saturating_add(steps);
    }

    fn emit(&mut self, i: I<'static>) {
        self.spend(1);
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
        for (p, port) in spec.written().iter().enumerate() {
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
        for (o, port) in spec.outs.iter().enumerate() {
            let l = self.local(ValType::F32);
            self.outs.push((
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
            self.statement(stmt)?;
            self.check_cost(stmt.pos())?;
        }
        let end = Pos {
            line: program.last().map_or(1, |s| s.pos().line),
            col: 1,
        };
        if let Some(o) = self.outs.iter().position(|o| o.3.is_none()) {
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
        for &(at, l, stream, _) in &self.outs {
            if !stream {
                code.extend([I::LocalGet(at), I::LocalGet(l), I::F32Store(mem(0))]);
            }
        }
        code.push(I::End);
        Ok(self.module(code))
    }

    /// Whether `name` may be bound here: not a port, not bound already.
    fn bindable(&self, name: &str, pos: Pos) -> Result<(), Error> {
        let spec = self.spec;
        if spec
            .written()
            .iter()
            .chain(&spec.outs)
            .any(|p| p.name == *name)
        {
            return fail(
                pos,
                format!("'{name}' is a port of kind.oj: bind another name"),
            );
        }
        if self.names.contains_key(name) {
            return fail(
                pos,
                format!("'{name}' is already bound: each name is bound once"),
            );
        }
        Ok(())
    }

    /// Refuse what stands only at the top of the program, outside loops and
    /// `once` blocks.
    fn at_top(&self, what: &str, pos: Pos) -> Result<(), Error> {
        if self.blocks > 0 {
            return fail(
                pos,
                format!("{what} stands at the top of the program, outside loops and once blocks"),
            );
        }
        Ok(())
    }

    fn statement(&mut self, stmt: &Stmt) -> Result<(), Error> {
        match stmt {
            Stmt::Let(name, value, pos) => {
                if let Expr::Call(call, args) = &value.expr {
                    if call == "table" {
                        return self.make_table(name, args, value.pos, *pos);
                    }
                }
                self.bindable(name, *pos)?;
                self.expr(value)?;
                let l = self.local(ValType::F32);
                self.emit(I::LocalSet(l));
                self.names.insert(name.clone(), Var::Local(l));
            }
            Stmt::Var(name, value, pos) => {
                self.bindable(name, *pos)?;
                self.expr(value)?;
                let l = self.local(ValType::F32);
                self.emit(I::LocalSet(l));
                self.names.insert(name.clone(), Var::Mut(l));
            }
            Stmt::Const(name, value, pos) => {
                self.at_top("a const", *pos)?;
                self.bindable(name, *pos)?;
                let v = self.const_value(value, "a const")?;
                self.names.insert(name.clone(), Var::Const(v));
            }
            Stmt::Set(name, adds, value, pos) => self.set(name, *adds, value, *pos)?,
            Stmt::Write(name, index, adds, value, pos) => {
                let slot = self.place(name, index, *pos)?;
                let (at, v) = (self.local(ValType::I32), self.local(ValType::F32));
                self.emit(I::LocalSet(at));
                if *adds {
                    self.emits([I::LocalGet(at), I::F32Load(mem(slot))]);
                }
                self.expr(value)?;
                if *adds {
                    self.emit(I::F32Add);
                }
                self.emit(I::LocalSet(v));
                // A table holds numbers: what is not one is kept as 0, as
                // what is too small to matter, so that it never sticks nor
                // slows the processor down.
                self.flush(v);
                self.emits([I::LocalGet(at), I::LocalGet(v), I::F32Store(mem(slot))]);
            }
            Stmt::For(name, from, to, body, pos) => self.for_loop(name, from, to, body, *pos)?,
            Stmt::Once(body, pos) => self.once_block(body, *pos)?,
        }
        Ok(())
    }

    /// `name = value`, or `name += value`: a `var`, or an output.
    fn set(&mut self, name: &str, adds: bool, value: &Node, pos: Pos) -> Result<(), Error> {
        let spec = self.spec;
        let refused = match self.names.get(name) {
            Some(Var::Mut(l)) => {
                let l = *l;
                if adds {
                    self.emit(I::LocalGet(l));
                }
                self.expr(value)?;
                if adds {
                    self.emit(I::F32Add);
                }
                self.emit(I::LocalSet(l));
                return Ok(());
            }
            Some(Var::Count(..)) => Some(format!(
                "'{name}' counts the loop's passes, and cannot be set"
            )),
            Some(Var::Const(_)) => Some(format!("'{name}' is a const, and cannot be set")),
            Some(Var::Table(..)) => Some(format!(
                "'{name}' is a table: set one of its places, with {name}[i] = ..."
            )),
            _ => None,
        };
        if let Some(why) = refused {
            return fail(pos, why);
        }
        let Some(o) = spec.outs.iter().position(|p| p.name == *name) else {
            let input = spec.written().iter().any(|p| p.name == *name);
            let what = match self.names.get(name) {
                Some(_) if input => format!("'{name}' is an input, and only an output is set"),
                Some(_) => format!("'{name}' is a binding, and only an output or a var is set (write 'var {name} = ...' to set it again)"),
                None => format!("there is no output '{name}' in kind.oj; write 'let {name} = ...' to bind a name"),
            };
            return fail(pos, what);
        };
        if self.blocks > 0 {
            return fail(
                pos,
                format!(
                    "the output '{name}' is set once a sample, outside loops and once blocks: \
                     add up in a var, and set it after the loop"
                ),
            );
        }
        if adds {
            return fail(
                pos,
                format!("an output is set once, so it takes '=', not '+=': write '{name} = ...'"),
            );
        }
        if let Some(before) = self.outs[o].3 {
            return fail(
                pos,
                format!(
                    "the output '{name}' is set already, on line {}",
                    before.line
                ),
            );
        }
        self.expr(value)?;
        let (at, l, stream, _) = self.outs[o];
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
        self.outs[o].3 = Some(pos);
        if !spec.written().iter().any(|p| p.name == *name) {
            self.names.insert(name.to_string(), Var::Local(l));
        }
        Ok(())
    }

    /// `let name = table(size)`: room for its numbers in the state, zeroed
    /// by the host.
    fn make_table(&mut self, name: &str, args: &[Node], call: Pos, pos: Pos) -> Result<(), Error> {
        self.at_top("a table", pos)?;
        self.bindable(name, pos)?;
        if args.len() != 1 {
            return fail(
                call,
                format!("table takes (size), not {} arguments", args.len()),
            );
        }
        let size = self.const_value(&args[0], "a table's size")?;
        if size.fract() != 0.0 || !(1.0..=MAX_TABLE as f32).contains(&size) {
            return fail(
                args[0].pos,
                format!("a table's size is a whole number from 1 to {MAX_TABLE}, not {size}"),
            );
        }
        let len = size as u32;
        self.table = self.table.saturating_add(len as u64);
        if self.table > MAX_TABLE {
            return fail(
                call,
                format!(
                    "the tables of a kind.sig hold at most {MAX_TABLE} numbers together, and \
                     with this one they hold {}",
                    self.table
                ),
            );
        }
        let slot = self.room(4 * len as u64);
        self.names.insert(name.to_string(), Var::Table(slot, len));
        Ok(())
    }

    /// The value of `node`, worked out now: numbers, consts, `pi`, `tau`,
    /// arithmetic on them, and `min max floor abs`, each as a running
    /// program works it out ([`fold`]), so a const is the number its
    /// expression gives at a sample. Only the result must be finite: a part
    /// that is not (`min(1 / 0, 5)`) gives what it gives at a sample too.
    /// `what` is what it is, for a refusal.
    fn const_value(&self, node: &Node, what: &str) -> Result<f32, Error> {
        let v = self.folded(node, what)?;
        if !v.is_finite() {
            return fail(node.pos, format!("{what} works out as {v}, not a number"));
        }
        Ok(v)
    }

    fn folded(&self, node: &Node, what: &str) -> Result<f32, Error> {
        let not = |n: &str| {
            fail(
                node.pos,
                format!(
                    "{what} is known when the program is compiled, from numbers and consts, and \
                     {n} is not"
                ),
            )
        };
        Ok(match &node.expr {
            Expr::Num(v) => *v,
            Expr::Name(name) => match (self.names.get(name.as_str()), name.as_str()) {
                (Some(Var::Const(v)), _) => *v,
                (None, "pi") => std::f32::consts::PI,
                (None, "tau") => std::f32::consts::TAU,
                _ => return not(&format!("'{name}'")),
            },
            Expr::Neg(inner) => fold::neg(self.folded(inner, what)?),
            Expr::Bin(op, a, b) => fold::binary(op, self.folded(a, what)?, self.folded(b, what)?),
            Expr::Call(name, args) if matches!(name.as_str(), "min" | "max" | "floor" | "abs") => {
                let wants = if matches!(name.as_str(), "min" | "max") {
                    2
                } else {
                    1
                };
                self.arity(name, args, node.pos, wants, wants)?;
                let a = self.folded(&args[0], what)?;
                match name.as_str() {
                    "min" => fold::min(a, self.folded(&args[1], what)?),
                    "max" => fold::max(a, self.folded(&args[1], what)?),
                    "floor" => fold::floor(a),
                    _ => fold::abs(a),
                }
            }
            Expr::Call(name, _) => return not(&format!("{name}(...)")),
            Expr::Index(name, _) => return not(&format!("{name}[...]")),
        })
    }

    /// Code that leaves the address of the place `index` of the table
    /// `name` on the stack, less the offset it returns, which goes in the
    /// load or store. The index is rounded down and wrapped into the table:
    /// -1 is its last place, its size its first, and what is not a number
    /// its first, so no read or write leaves it.
    fn place(&mut self, name: &str, index: &Node, pos: Pos) -> Result<u64, Error> {
        let (slot, len) = match self.names.get(name) {
            Some(Var::Table(slot, len)) => (*slot, *len),
            Some(_) => {
                return fail(
                    pos,
                    format!(
                        "'{name}' is not a table, so it has no places to read or set with [ ]: \
                         make one with let {name} = table(N)"
                    ),
                )
            }
            None => {
                return fail(
                    pos,
                    format!(
                        "there is no table '{name}': make one above with let {name} = table(N)"
                    ),
                )
            }
        };
        // A loop's count that never leaves the table needs no wrapping.
        if let Expr::Name(n) = &index.expr {
            if let Some(&Var::Count(c, from, to)) = self.names.get(n.as_str()) {
                if from >= 0 && to as i64 <= len as i64 {
                    self.emits([
                        I::LocalGet(c),
                        I::I32Const(2),
                        I::I32Shl,
                        I::LocalGet(P_STATE),
                        I::I32Add,
                    ]);
                    return Ok(slot);
                }
            }
        }
        self.expr(index)?;
        let k = self.local(ValType::I32);
        let len = len as i32;
        self.emits([
            I::F32Floor,
            I::I32TruncSatF32S,
            I::I32Const(len),
            I::I32RemS,
            I::LocalTee(k),
            I::I32Const(len),
            I::I32Add,
            I::LocalGet(k),
            I::LocalGet(k),
            I::I32Const(0),
            I::I32LtS,
            I::Select,
            I::I32Const(2),
            I::I32Shl,
            I::LocalGet(P_STATE),
            I::I32Add,
        ]);
        Ok(slot)
    }

    /// The statements of a block, in a scope of their own: what they bind
    /// is gone after it.
    fn body(&mut self, body: &[Stmt]) -> Result<(), Error> {
        let outer = self.names.clone();
        self.blocks += 1;
        for stmt in body {
            self.statement(stmt)?;
        }
        self.blocks -= 1;
        self.names = outer;
        Ok(())
    }

    fn for_loop(
        &mut self,
        name: &str,
        from: &Node,
        to: &Node,
        body: &[Stmt],
        pos: Pos,
    ) -> Result<(), Error> {
        let bound = |g: &Gen, node: &Node| -> Result<i32, Error> {
            let v = g.const_value(node, "a loop's bound")?;
            if v.fract() != 0.0 || v.abs() > 1.0e6 {
                return fail(
                    node.pos,
                    format!("a loop's bound is a whole number of at most a million, not {v}"),
                );
            }
            Ok(v as i32)
        };
        let (lo, hi) = (bound(self, from)?, bound(self, to)?);
        if hi < lo {
            return fail(
                to.pos,
                format!(
                    "this loop from {lo} to {hi} runs backwards: write the smaller bound first"
                ),
            );
        }
        self.bindable(name, pos)?;
        let count = (hi - lo) as u64;
        let passes = self.times.saturating_mul(count);
        let (total, cap, what) = match self.once {
            false => (&mut self.passes, MAX_PASSES, "a sample"),
            true => (&mut self.once_passes, MAX_ONCE_PASSES, "their once blocks"),
        };
        *total = total.saturating_add(passes);
        if *total > cap {
            let total = *total;
            return fail(
                pos,
                format!(
                    "the loops of a kind.sig run at most {cap} passes for {what}, a loop inside \
                     another once for each of its passes, and with this one they run {total}"
                ),
            );
        }
        let start = self.code.len();
        let before = self.cost;
        let c = self.local(ValType::I32);
        self.emits([I::I32Const(lo), I::LocalSet(c), I::Loop(BlockType::Empty)]);
        let mark = self.cost;
        let (times, outer) = (self.times, self.names.clone());
        self.times = passes;
        self.names.insert(name.to_string(), Var::Count(c, lo, hi));
        self.body(body)?;
        self.names = outer;
        self.times = times;
        self.emits([
            I::LocalGet(c),
            I::I32Const(1),
            I::I32Add,
            I::LocalTee(c),
            I::I32Const(hi),
            I::I32LtS,
            I::BrIf(0),
            I::End,
        ]);
        if count == 0 {
            // A loop that never runs: checked, and left out.
            self.code.truncate(start);
            self.cost = before;
        } else {
            self.cost = mark.saturating_add(self.cost.saturating_sub(mark).saturating_mul(count));
        }
        Ok(())
    }

    fn once_block(&mut self, body: &[Stmt], pos: Pos) -> Result<(), Error> {
        self.at_top("a once block", pos)?;
        let flag = self.room(4);
        self.flags.push(flag);
        self.emits([
            I::LocalGet(P_STATE),
            I::I32Load(mem(flag)),
            I::I32Eqz,
            I::If(BlockType::Empty),
        ]);
        let mark = self.cost;
        self.once = true;
        self.body(body)?;
        self.once = false;
        let spent = self.cost.saturating_sub(mark);
        self.cost = mark;
        self.once_cost = self.once_cost.saturating_add(spent);
        if self.once_cost > MAX_ONCE_COST {
            return fail(
                pos,
                format!(
                    "the once blocks of a kind.sig take at most {MAX_ONCE_COST} steps together, \
                     and with this one they take {}: make them smaller",
                    self.once_cost
                ),
            );
        }
        self.emits([
            I::LocalGet(P_STATE),
            I::I32Const(1),
            I::I32Store(mem(flag)),
            I::End,
        ]);
        Ok(())
    }

    fn check_cost(&self, pos: Pos) -> Result<(), Error> {
        if self.cost > MAX_COST as u64 {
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
            Some(Var::Local(l) | Var::Mut(l)) => self.emit(I::LocalGet(l)),
            Some(Var::Const(v)) => self.emit(f(v)),
            Some(Var::Count(c, ..)) => self.emits([I::LocalGet(c), I::F32ConvertI32S]),
            Some(Var::Table(..)) => {
                return fail(
                    pos,
                    format!("'{name}' is a table: read one of its places, with {name}[i]"),
                )
            }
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
                        I::F64Const(REM_LIMIT.into()),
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
            Expr::Index(name, index) => {
                let slot = self.place(name, index, node.pos)?;
                self.emit(I::F32Load(mem(slot)));
            }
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

    /// A number known when the program is compiled, for an argument that
    /// sizes state.
    fn constant(&self, node: &Node) -> Option<f32> {
        self.const_value(node, "").ok()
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
        if self.blocks > 0 && STATEFUL.contains(&name) {
            return fail(
                pos,
                format!(
                    "{name} keeps a state of its own for the place it is called from, so it is \
                     called outside loops and once blocks: keep what a loop remembers in a table"
                ),
            );
        }
        match name {
            "table" => {
                return fail(
                    pos,
                    "table(N) makes a table, on a line of its own: let <name> = table(N)",
                )
            }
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
                self.spend(COST_TANH);
            }
            "exp" => {
                one(self, I::Call(F_EXP))?;
                self.spend(COST_EXP);
            }
            "sin" | "cos" => {
                self.arity(name, args, pos, 1, 1)?;
                self.expr(&args[0])?;
                self.emits([f(1.0 / std::f32::consts::TAU), I::F32Mul]);
                if name == "cos" {
                    self.emits([f(0.25), I::F32Add]);
                }
                self.emit(I::Call(F_TURNS));
                self.spend(COST_TURNS);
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
                self.spend(COST_EXP);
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
                    self.spend(COST_TURNS);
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
            Some(arg) => match self.constant(arg) {
                Some(v) => v,
                None => {
                    return fail(
                        arg.pos,
                        "noise takes its seed as a number written here, or a const",
                    )
                }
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
        self.spend(2 * COST_TURNS);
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
            Some(arg) => match self.constant(arg) {
                Some(v) if v > 0.0 && v <= MAX_DELAY_SECONDS => v,
                _ => {
                    return fail(
                        arg.pos,
                        format!(
                            "delay's longest time is a number of seconds written here or a \
                             const, above 0 and at most {MAX_DELAY_SECONDS}"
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
        types.ty().function([ValType::I32], []);
        let mut functions = FunctionSection::new();
        for ty in [0, 1, 2, 2, 2, 3] {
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
        exports.export("oj_kept", ExportKind::Func, F_KEPT);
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
        // oj_kept(state): the once blocks run again for a state another
        // module left.
        let mut kept = Function::new([]);
        for &flag in &self.flags {
            for i in [I::LocalGet(0), I::I32Const(0), I::I32Store(mem(flag))] {
                kept.instruction(&i);
            }
        }
        kept.instruction(&I::End);
        code.function(&kept);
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
        kept: TypedFunc<i32, ()>,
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
        let kept = instance.get_typed_func(&mut store, "oj_kept").unwrap();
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
            kept,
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

    /// Numbers at the edges of what the operators do: signed zeros, tiny
    /// numbers, quotients at the remainder's limit, the largest numbers,
    /// infinities and what is not a number.
    const EDGES: &[f32] = &[
        0.0,
        -0.0,
        1.0,
        -1.0,
        3.0,
        -3.0,
        7.0,
        0.1,
        2.5,
        -2.5,
        1e-45,
        1e-40,
        1.175_494_4e-38,
        536_870_911.0,
        536_870_912.0,
        2_000_000_000.0,
        2_147_483_648.0,
        2.970_135_9e16,
        1e30,
        3e38,
        f32::MAX,
        -f32::MAX,
        std::f32::consts::PI,
        f32::INFINITY,
        f32::NEG_INFINITY,
        f32::NAN,
    ];

    /// The same number, bit for bit; what is not a number, as any such.
    fn same(a: f32, b: f32) -> bool {
        a.to_bits() == b.to_bits() || (a.is_nan() && b.is_nan())
    }

    #[test]
    fn the_folded_operators_give_what_the_program_gives_bit_for_bit() {
        let manifest = "kind made.ops\nin a value\nin b value\nout r value\n";
        type Folded = fn(f32, f32) -> f32;
        let calls: &[(&str, Folded)] = &[
            ("min(a, b)", fold::min),
            ("max(a, b)", fold::max),
            ("-a", |a, _| fold::neg(a)),
            ("floor(a)", |a, _| fold::floor(a)),
            ("abs(a)", |a, _| fold::abs(a)),
        ];
        let binary = fold::BINARY.iter().map(|op| (format!("a {op} b"), None));
        let calls = calls.iter().map(|(s, f)| (s.to_string(), Some(*f)));
        for (expr, call) in binary.chain(calls) {
            let mut node = node(manifest, &format!("r = {expr}\n"));
            for &a in EDGES {
                for &b in EDGES {
                    let ran = node.block(&[Given::Value(a), Given::Value(b)], 1)[0][0];
                    let folded = match call {
                        Some(f) => f(a, b),
                        None => fold::binary(&expr[2..expr.len() - 2], a, b),
                    };
                    assert!(
                        same(ran, folded),
                        "{expr} for a = {a:?}, b = {b:?}: the program gives {ran:?}, folded {folded:?}"
                    );
                }
            }
        }
    }

    #[test]
    fn a_const_is_the_number_its_expression_gives_at_a_sample() {
        let manifest = "kind made.c\nout r value\n";
        let at_a_sample = |e: &str| node(manifest, &format!("r = {e}\n")).block(&[], 1)[0][0];
        let as_const =
            |e: &str| node(manifest, &format!("const C = {e}\nr = C\n")).block(&[], 1)[0][0];
        let exprs = [
            "2000000000 % 3",
            "2147483648 % 3",
            "-2147483648 % 3",
            "29701359000000000 % 13",
            "536870911 % 1",
            "1610612735 % 3",
            "7 % 3",
            "-7 % 3",
            "7 % -3",
            "5.5 % -2",
            "0.75 % 0.25",
            "1 % 0.00000000000000000000000000000000000000001",
            "3 % 0",
            "-0 % 3",
            "1 / 3",
            "0.1 + 0.2",
            "0.1 * 3",
            "16777216 + 1",
            "min(0, -0)",
            "max(-0, 0)",
            "max(1 / min(0, -0), -5)",
            "min(1 / max(-0, 0), 5)",
            "min(1 / 0, 5)",
            "max(-1 / 0, -5)",
            "1 / 0 > 3",
            "(0 / 0 == 0 / 0) + 2",
            "(0 / 0 != 0 / 0) + 2",
            "(min(0 / 0, 1) == min(0 / 0, 1)) + 3",
            "(max(1, 0 / 0) != max(1, 0 / 0)) + 3",
            "floor(-2.5) + abs(-3) * pi",
            "300000000000000000000000000000000000000 * 10 * 0 + 1 < 2",
            "-(2.5 % 1)",
        ];
        for e in exprs {
            let (ran, folded) = (at_a_sample(e), as_const(e));
            assert!(
                same(ran, folded),
                "{e}: the program gives {ran:?}, the const {folded:?}"
            );
        }
        // What is not a finite number is refused as a const.
        for e in ["1 / 0", "0 / 0", "min(0 / 0, 1)", "3e38 * 10"] {
            let spec = oj_core::parse_kind(manifest).unwrap();
            let refused = compile(&spec, manifest, &format!("const C = {e}\nr = C\n")).unwrap_err();
            assert!(refused.contains("not a number"), "{e}: {refused}");
            assert!(!at_a_sample(e).is_finite());
        }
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
        let mut organ = node(
            "kind made.organ\nin notes event note\nout audio stream\n",
            &program("made.organ"),
        );
        let out = organ.block(&[Given::Events(vec![(0, on)])], 256);
        assert!(out[0].iter().any(|s| s.abs() > 0.1));
        assert!(out[0].iter().all(|s| s.abs() < 1.0));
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
            // Loops, tables, consts and once blocks.
            (
                "var s = 0\nfor i in 0..v { s += i }\naudio = s\n",
                "line 2, column 13",
                "a loop's bound is known when the program is compiled, from numbers and consts, and 'v' is not",
            ),
            (
                "let k = 4\nfor i in 0..k { }\naudio = 0\n",
                "line 2, column 13",
                "'k' is not",
            ),
            (
                "for i in 0..sine(1) { }\naudio = 0\n",
                "line 1, column 13",
                "sine(...) is not",
            ),
            (
                "for i in 0..2.5 { }\naudio = 0\n",
                "line 1, column 13",
                "a whole number",
            ),
            (
                "for i in 4..2 { }\naudio = 0\n",
                "line 1, column 13",
                "runs backwards",
            ),
            (
                "for i in 0..5000 { }\naudio = 0\n",
                "line 1, column 5",
                "at most 4096 passes for a sample",
            ),
            (
                // 64 + 64 x 64: a nest of 64 by 64 is past the cap.
                "for i in 0..64 {\n  for j in 0..64 { }\n}\naudio = 0\n",
                "line 2, column 7",
                "and with this one they run 4160",
            ),
            (
                // 64 + 64 x 63 passes are let through, and the steps end it.
                "for i in 0..64 {\n  for j in 0..63 { }\n}\naudio = 0\n",
                "line 1, column 5",
                "does more for each sample",
            ),
            (
                "const N = 64\nfor i in 0..N {\n  for j in 0..N + 1 { }\n}\naudio = 0\n",
                "line 3, column 7",
                "a loop inside another once for each of its passes, and with this one they run 4224",
            ),
            (
                "let t = table(8)\nvar s = 0\nfor i in 0..800 { s += tanh(t[i * 3]) }\naudio = s\n",
                "line 3, column 5",
                "does more for each sample",
            ),
            (
                "audio = audio[0]\n",
                "line 1, column 9",
                "'audio' is not a table, so it has no places to read or set with [ ]",
            ),
            (
                "let t = table(4)\naudio = t + 1\n",
                "line 2, column 9",
                "'t' is a table: read one of its places, with t[i]",
            ),
            (
                "let t = table(4)\nlet u = table(4)\naudio = t[u]\n",
                "line 3, column 11",
                "'u' is a table",
            ),
            (
                "audio = w[1]\n",
                "line 1, column 9",
                "there is no table 'w'",
            ),
            (
                "let t = table(4)\nt = 1\naudio = 0\n",
                "line 2, column 1",
                "set one of its places",
            ),
            (
                "let t = table(v)\naudio = 0\n",
                "line 1, column 15",
                "a table's size is known when the program is compiled",
            ),
            (
                "let t = table(0)\naudio = 0\n",
                "line 1, column 15",
                "a whole number from 1 to 262144",
            ),
            (
                "let t = table(200000)\nlet u = table(100000)\naudio = 0\n",
                "line 2, column 9",
                "at most 262144 numbers together, and with this one they hold 300000",
            ),
            (
                "audio = table(4)\n",
                "line 1, column 9",
                "on a line of its own",
            ),
            (
                "for i in 0..4 { let t = table(4) }\naudio = 0\n",
                "line 1, column 21",
                "a table stands at the top of the program",
            ),
            (
                "var s = 0\nfor i in 0..4 { s += sine(100 * i) }\naudio = s\n",
                "line 2, column 22",
                "sine keeps a state of its own",
            ),
            (
                "once { let p = prev(audio) }\naudio = 0\n",
                "line 1, column 16",
                "prev keeps a state",
            ),
            (
                "for i in 0..4 { audio = i }\n",
                "line 1, column 17",
                "set once a sample, outside loops",
            ),
            (
                "for i in 0..4 { i = 2 }\naudio = 0\n",
                "line 1, column 17",
                "'i' counts the loop's passes, and cannot be set",
            ),
            (
                "const N = 4\nN = 5\naudio = 0\n",
                "line 2, column 1",
                "'N' is a const",
            ),
            (
                "const N = audio * 2\naudio = 0\n",
                "line 1, column 11",
                "a const is known when the program is compiled, from numbers and consts, and 'audio' is not",
            ),
            (
                "const N = 1 / 0\naudio = 0\n",
                "line 1, column 11",
                "works out as inf",
            ),
            ("audio += 1\n", "line 1, column 1", "takes '=', not '+='"),
            (
                "for i in 0..4 {\n  let x = i\naudio = 0\n",
                "line 1, column 1",
                "never closed",
            ),
            (
                "for i in 0..4\n{ }\naudio = 0\n",
                "line 1, column 14",
                "the block starts on the same line",
            ),
            (
                "for 1 in 0..4 { }\naudio = 0\n",
                "line 1, column 5",
                "a name comes after 'for'",
            ),
            (
                "for i of 0..4 { }\naudio = 0\n",
                "line 1, column 7",
                "'in' comes here",
            ),
            (
                "once { once { } }\naudio = 0\n",
                "line 1, column 8",
                "a once block stands at the top",
            ),
            (
                "for i in 0..2 { for j in 0..2 { for k in 0..2 { for l in 0..2 { for m in 0..2 { for n in 0..2 { for o in 0..2 { for p in 0..2 { for q in 0..2 { } } } } } } } } }\naudio = 0\n",
                "line 1, column 129",
                "nest at most 8 deep",
            ),
            (
                "for i in 0..4 { }\nlet i = 1\nlet i = 2\naudio = 0\n",
                "line 3, column 5",
                "already bound",
            ),
            (
                "for audio in 0..4 { }\naudio = 0\n",
                "line 1, column 5",
                "is a port of kind.oj",
            ),
            (
                "let t = table(4)\nonce { for i in 0..70000 { t[i] = i } }\naudio = 0\n",
                "line 2, column 12",
                "at most 65536 passes for their once blocks",
            ),
            (
                "let t = table(4)\nonce { for i in 0..60000 { t[i] = tanh(i) } }\naudio = 0\n",
                "line 2, column 1",
                "the once blocks of a kind.sig take at most 500000 steps together",
            ),
            ("let for = 1\naudio = 0\n", "line 1, column 5", "word of the language"),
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
        "==", "!=", "\n", ";", "#", "@", "..", "1e", "3.4.5", "é", "for", "in", "var", "const",
        "once", "table", "{", "}", "[", "]", "+=", "0..4", "i", "w", "w[i]",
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
        expression_of(dice, depth, bound, false)
    }

    /// As [`expression`]; a `pure` one calls no stateful function, so that
    /// it may stand in a loop.
    fn expression_of(dice: &mut Dice, depth: u32, bound: &[String], pure: bool) -> String {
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
        let sub = |dice: &mut Dice| expression_of(dice, depth - 1, bound, pure);
        match dice.below(6) {
            0 | 1 => {
                let op = dice.pick(&["+", "-", "*", "/", "%", "<", ">=", "==", "!="]);
                format!("({} {op} {})", sub(dice), sub(dice))
            }
            2 => format!("-{}", sub(dice)),
            _ => {
                let usable: Vec<_> = FUNCTIONS
                    .iter()
                    .filter(|(n, _)| !pure || !STATEFUL.contains(n))
                    .filter(|(n, _)| !pure || !matches!(*n, "key" | "gate" | "vel"))
                    .collect();
                let (name, args) = *usable[dice.below(usable.len())];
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

    #[test]
    fn a_loop_adds_up_its_passes_and_a_table_keeps_its_numbers() {
        let m = "kind made.sum\nin x value\nout s value\nout t value\nout c stream\n";
        let source = "\
const N = 4
let hist = table(N)
let w = (prev(w) + 1) % N
hist[w] = x
var acc = 0
for i in 0..N {
  for j in 1..3 { acc += i * j }
}
var sum = 0
for k in 0..N { sum += hist[k] }
let count = table(1)
count[0] += 1
s = acc
t = sum
c = count[0]
";
        let mut sum = node(m, source);
        // 3 * (0 + 1 + 2 + 3) = 18; the last four inputs, summed.
        let out = sum.block(&[Given::Value(2.0)], 3);
        assert_eq!(out[0], [18.0]);
        assert_eq!(out[1], [6.0]);
        assert_eq!(out[2], [1.0, 2.0, 3.0]);
        let out = sum.block(&[Given::Value(0.5)], 2);
        // Two of the 2s, and two of the halves.
        assert_eq!(out[1], [2.0 * 2.0 + 2.0 * 0.5]);
        assert_eq!(out[2], [4.0, 5.0]);
        // A loop that never runs, and one from below 0.
        let m = "kind made.none\nout v value\n";
        let mut none = node(
            m,
            "var s = 1\nfor i in 3..3 { s += 100 }\nfor i in -2..1 { s += i }\nv = s\n",
        );
        assert_eq!(none.block(&[], 1)[0], [-2.0]);
    }

    #[test]
    fn a_loop_that_never_runs_may_hold_loops_of_any_length_and_costs_nothing() {
        // Inside it the passes and steps multiply past any number, which
        // must neither panic (a debug build checks every sum) nor count.
        let m = "kind made.empty\nin x value\nout v value\n";
        let huge = "\
    for j in 0..1000000 {
      for k in -1000000..1000000 {
        for l in 0..1000000 {
          for n in 0..1000000 {
            for o in 0..1000000 {
              s += tanh(exp(x * j * k * l * n * o))
              t[o] += exp(s)
            }
            s += exp(x)
          }
          s += exp(x)
        }
      }
    }
";
        let program = |outer: &str, after: &str| {
            format!(
                "let t = table(1)\nvar s = 1\nfor i in {outer} {{\n{huge}}}\n{after}v = s + t[0]\n"
            )
        };
        let mut never = node(m, &program("0..0", ""));
        assert_eq!(never.block(&[Given::Value(0.5)], 2)[0], [1.0]);
        let mut never = node(m, &program("5..5", ""));
        assert_eq!(never.block(&[Given::Value(0.5)], 2)[0], [1.0]);
        // It costs nothing: as many steps fit after it as with no loop.
        let spec = oj_core::parse_kind(m).unwrap();
        let most = |with: bool| {
            let source = |n: usize| {
                let steps: String = (0..n).map(|_| "s += tanh(s)\n").collect();
                match with {
                    true => program("0..0", &steps),
                    false => format!("let t = table(1)\nvar s = 1\n{steps}v = s + t[0]\n"),
                }
            };
            let (mut low, mut high) = (0, 1000);
            while low + 1 < high {
                let mid = (low + high) / 2;
                match compile(&spec, m, &source(mid)) {
                    Ok(_) => low = mid,
                    Err(e) if e.contains("does more for each sample") => high = mid,
                    Err(e) => panic!("{e}"),
                }
            }
            low
        };
        let fits = most(false);
        assert!(fits > 10 && fits < 999, "{fits}");
        assert_eq!(most(true), fits);
        // A loop that runs once refuses the same loops, at its first.
        let once = refused(m, &program("0..1", ""));
        assert!(
            once.contains("line 4, column 5") && once.contains("4096"),
            "{once}"
        );
        // So does a once block, against its own caps.
        let in_once = format!("let t = table(1)\nvar s = 1\nonce {{\n{huge}}}\nv = t[0]\n");
        let in_once = refused(m, &in_once);
        assert!(in_once.contains("65536"), "{in_once}");
    }

    #[test]
    fn a_table_index_is_wrapped_into_the_table_and_never_leaves_it() {
        let m = "kind made.wrap\nin x value\nout v value\n";
        let source = "\
let before = table(3)
let t = table(5)
let after = table(3)
once {
  for i in 0..5 { t[i] = i + 1 }
  for i in 0..3 {
    before[i] = 100
    after[i] = 100
  }
}
t[x + 1000] += 0
v = t[x]
";
        let mut node = node(m, source);
        let cases = [
            (0.0, 1.0),
            (4.0, 5.0),
            (5.0, 1.0),
            (6.9, 2.0),
            (-1.0, 5.0),
            (-0.5, 5.0),
            (-5.0, 1.0),
            (-6.0, 5.0),
            (1e30, 3.0),
            (-1e30, 3.0),
            (f32::NAN, 1.0),
            (f32::INFINITY, 3.0),
            (f32::NEG_INFINITY, 3.0),
        ];
        for (x, want) in cases {
            assert_eq!(node.block(&[Given::Value(x)], 1)[0], [want], "t[{x}]");
        }
        // Held to i32::MAX and i32::MIN: 2 and -3 + 5 = 2 once wrapped,
        // so 3. Every write stayed in the table: the tables around it, at
        // its two sides in the state, still hold 100.
        let data = node.memory.data(&node.store);
        let word = |at: usize| f32::from_le_bytes(data[at..at + 4].try_into().unwrap());
        for i in (0..3).chain(8..11) {
            assert_eq!(word(node.state + 4 * i), 100.0);
        }
    }

    #[test]
    fn a_once_block_runs_at_the_first_sample_and_again_for_another_program() {
        let m = "kind made.once\nout v value\n";
        let source = "let t = table(1)\nonce { t[0] += 1 }\nv = t[0]\n";
        let mut once = node(m, source);
        // The run for no frames moves nothing on, a once block's writes
        // too: the first sample still runs it, and only it.
        assert_eq!(once.block(&[], 0)[0], [0.0]);
        assert_eq!(once.block(&[], 4)[0], [1.0]);
        assert_eq!(once.block(&[], 64)[0], [1.0]);
        // Another program with a state of the same size, given this state
        // as an edit gives it (copied, then oj_kept): its once block runs
        // again, and only once.
        let spec = oj_core::parse_kind(m).unwrap();
        let other = compile(
            &spec,
            m,
            "let t = table(1)\nonce { t[0] += 10 }\nv = t[0]\n",
        )
        .unwrap();
        let mut edited = node_of(&Engine::default(), m, &other);
        let kept = once.memory.data(&once.store)[once.state..once.state + 16].to_vec();
        let state = edited.state;
        edited.memory.data_mut(&mut edited.store)[state..state + 16].copy_from_slice(&kept);
        edited.kept.call(&mut edited.store, state as i32).unwrap();
        assert_eq!(edited.block(&[], 2)[0], [11.0]);
        assert_eq!(edited.block(&[], 2)[0], [11.0]);
    }

    #[test]
    fn consts_size_tables_delays_and_seeds_and_read_as_numbers() {
        let m = "kind made.c\nin audio stream\nout audio stream\nout n value\n";
        let source = "\
const SECONDS = 0.25 * 2
const N = floor(max(3, 2) * 4) + -1 % 2
let t = table(N)
t[N - 1] = 7
audio = delay(audio, 0.1, SECONDS) + noise(N) * 0
n = t[-1] + N + pi * 0
";
        let mut node = node(m, source);
        let out = node.block(&[Given::Stream(test_sound(8))], 8);
        assert_eq!(out[1], [7.0 + 11.0]);
    }

    #[test]
    fn random_programs_with_loops_and_tables_validate_and_never_trap() {
        let spec = oj_core::parse_kind(FUZZ).unwrap();
        let engine = Engine::default();
        let mut dice = Dice(0x1007_7ab1_e5ee_d5ed);
        let wild = [
            f32::NAN,
            f32::INFINITY,
            f32::NEG_INFINITY,
            f32::MAX,
            -1e30,
            0.0,
            1.0,
            -7.5,
        ];
        let (mut ran, mut refused) = (0, 0);
        for _ in 0..200 {
            let n = 1 + dice.below(70);
            let lo = dice.below(5) as i32 - 2;
            let hi = lo + dice.below(40) as i32;
            let outer = ["i".to_string(), "acc".to_string(), "x".to_string()];
            let inner = |dice: &mut Dice| expression_of(dice, 3, &outer, true);
            let mut text = format!("const N = {n}\nlet w = table(N)\nvar acc = 0\n");
            text.push_str(&format!(
                "once {{\n  for j in 0..N {{ w[j] = {} }}\n}}\n",
                expression_of(&mut dice, 2, &["j".to_string()], true)
            ));
            text.push_str(&format!(
                "for i in {lo}..{hi} {{\n  w[{}] += {}\n  acc += w[{}]\n}}\n",
                inner(&mut dice),
                inner(&mut dice),
                inner(&mut dice)
            ));
            text.push_str(&format!("y = acc + w[{}]\n", expression(&mut dice, 3, &[])));
            text.push_str(&format!("z = {}\n", expression(&mut dice, 2, &[])));
            let module = match compile(&spec, FUZZ, &text) {
                Ok(module) => module,
                Err(e) => {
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
                node.block(
                    &[
                        Given::Stream(samples),
                        Given::Value(wild[block % wild.len()]),
                        Given::Events(vec![(1, [0; 3])]),
                        Given::Events(vec![]),
                    ],
                    [MAX_BLOCK, 1, 0][block],
                );
            }
            ran += 1;
        }
        assert!(ran > 100, "{ran} ran, {refused} refused");
    }

    #[test]
    fn a_program_at_the_loop_caps_runs_well_inside_a_written_kinds_time() {
        // The heaviest a sample may be, through loops over tables, and the
        // heaviest once block, run as the host runs a written kind: blocks
        // of 64 frames at 48 kHz, each run allowed 5 ms.
        let manifest = "kind made.heavy\nin audio stream\nin v value default=1 min=0 max=10\nout audio stream\n";
        let patience = crate::sandbox::WRITTEN_PATIENCE as f64;
        let frames = 64;
        let block_time = frames as f64 / 48_000.0;
        let spec = oj_core::parse_kind(manifest).unwrap();
        // The largest count of `body` passes within the caps.
        let largest = |make: Make| {
            let (mut low, mut high) = (1, 70_000);
            while low + 1 < high {
                let mid = (low + high) / 2;
                match compile(&spec, manifest, &make(mid)) {
                    Ok(_) => low = mid,
                    Err(e) if e.contains("at most") || e.contains("does more") => high = mid,
                    Err(e) => panic!("{e}"),
                }
            }
            (low, make(low))
        };
        // A program of `n` passes.
        type Make = fn(usize) -> String;
        let programs: [(&str, Make); 4] = [
            ("a convolution", |n| {
                format!("const N = {n}\nlet h = table(N)\nlet x = table(N)\nlet w = (prev(w) + 1) % N\nx[w] = audio\nvar y = 0\nfor k in 0..N {{ y += h[k] * x[w - k] }}\naudio = y\n")
            }),
            ("partials", |n| {
                format!("let p = phasor(110)\nvar y = 0\nfor k in 1..{} {{ y += sin(tau * p * k) / k }}\naudio = y\n", n + 1)
            }),
            ("tanh over a table", |n| {
                format!("let t = table(4096)\nvar y = 0\nfor k in 0..{n} {{ y += tanh(t[k * 7 + audio * 100]) }}\naudio = y\n")
            }),
            ("a once block at its cap", |n| {
                format!("let t = table(65536)\nonce {{\n  for i in 0..{n} {{ t[i] = exp(sin(i)) }}\n}}\nlet p = phasor(100) * 65536\naudio = t[p]\n")
            }),
        ];
        let engine = Engine::default();
        for (what, make) in &programs {
            let (count, program) = largest(*make);
            let module = compile(&spec, manifest, &program).unwrap();
            let input = test_sound(frames);
            // The first block of a node, which runs its once blocks.
            let mut firsts = Vec::new();
            for _ in 0..9 {
                let mut node = node_of(&engine, manifest, &module);
                let started = Instant::now();
                node.block(&[Given::Stream(input.clone()), Given::Value(3.0)], frames);
                firsts.push(started.elapsed().as_secs_f64());
            }
            let mut node = node_of(&engine, manifest, &module);
            let mut times = Vec::new();
            for _ in 0..60 {
                let started = Instant::now();
                node.block(&[Given::Stream(input.clone()), Given::Value(3.0)], frames);
                times.push(started.elapsed().as_secs_f64());
            }
            firsts.sort_by(f64::total_cmp);
            times.sort_by(f64::total_cmp);
            let (first, median) = (firsts[firsts.len() / 2], times[times.len() / 2]);
            eprintln!(
                "{what}, {count} passes: a block of {frames} takes {:.3} ms ({:.0}% of its time, \
                 {:.0}% of the 5 ms), the first {:.3} ms ({:.0}% of the 5 ms)",
                median * 1e3,
                100.0 * median / block_time,
                100.0 * median / patience,
                first * 1e3,
                100.0 * first / patience
            );
            assert!(median < block_time / 2.0, "{what}: {median} s a block");
            assert!(
                first < patience / 2.0,
                "{what}: {first} s for a first block"
            );
        }
    }
}
