// Reads a safetensors header and where every tensor lies. It never reads a
// tensor value. All its working space comes from the caller.
type Read<T> = Result<T, &'static str>;

const MAX_FILE: usize = 700 * 1024 * 1024;
const MAX_HEADER: u64 = 100_000_000;

struct Header<'a> {
    json: &'a [u8],
    data: usize,
}

fn header(file: &[u8]) -> Read<Header<'_>> {
    let (size, rest) = file
        .split_first_chunk::<8>()
        .ok_or("truncated safetensors file, need 8 bytes for the header length")?;
    let len = u64::from_le_bytes(*size);
    if len > MAX_HEADER {
        return Err("safetensors header length exceeds 100 MB");
    }
    let (json, data) = rest
        .split_at_checked(len as usize)
        .ok_or("safetensors header length runs past the end of the file")?;
    if json.first() != Some(&b'{') {
        return Err("the safetensors header must start with a JSON object");
    }
    core::str::from_utf8(json).map_err(|_| "the safetensors header is not UTF-8")?;
    Ok(Header {
        json,
        data: data.len(),
    })
}

// A pair of offsets in the scratch space. Big endian so a sort on the
// bytes orders the ranges by start, then end, including empty tensors.
type Pair = [u8; 8];

fn pair(start: usize, end: usize) -> Pair {
    ((start as u64) << 32 | end as u64).to_be_bytes()
}

fn range(pair: Pair) -> core::ops::Range<usize> {
    let n = u64::from_be_bytes(pair);
    (n >> 32) as usize..n as u32 as usize
}

// JSON has only three shapes here: a map of strings, maps of tensor
// descriptors and arrays of unsigned integers. No recursion or heap.
// Store unescaped strings side by side, so even escaped keys compare equal.
struct Json<'a> {
    rest: &'a [u8],
    text: &'a mut [u8],
    used: usize,
}

const BAD_JSON: &str = "invalid JSON in the safetensors header";

impl<'a> Json<'a> {
    fn new(rest: &'a [u8], text: &'a mut [u8]) -> Self {
        Self {
            rest,
            text,
            used: 0,
        }
    }

    fn eat(&mut self, byte: u8) -> bool {
        while matches!(self.rest, [b' ' | b'\n' | b'\r' | b'\t', ..]) {
            self.rest = &self.rest[1..];
        }
        if self.rest.first() != Some(&byte) {
            return false;
        }
        self.rest = &self.rest[1..];
        true
    }

    fn need(&mut self, byte: u8) -> Read<()> {
        self.eat(byte).then_some(()).ok_or(BAD_JSON)
    }

    fn byte(&mut self) -> Read<u8> {
        let (&byte, rest) = self.rest.split_first().ok_or(BAD_JSON)?;
        self.rest = rest;
        Ok(byte)
    }

    fn hex(&mut self) -> Read<u32> {
        let mut code = 0;
        for _ in 0..4 {
            code = code * 16 + (self.byte()? as char).to_digit(16).ok_or(BAD_JSON)?;
        }
        Ok(code)
    }

    fn escape(&mut self) -> Read<char> {
        Ok(match self.byte()? {
            c @ (b'"' | b'\\' | b'/') => c as char,
            b'b' => '\u{8}',
            b'f' => '\u{c}',
            b'n' => '\n',
            b'r' => '\r',
            b't' => '\t',
            b'u' => {
                let mut code = self.hex()?;
                if (0xd800..=0xdbff).contains(&code) {
                    if self.byte()? != b'\\' || self.byte()? != b'u' {
                        return Err(BAD_JSON);
                    }
                    let low = self.hex()?;
                    if !(0xdc00..=0xdfff).contains(&low) {
                        return Err(BAD_JSON);
                    }
                    code = 0x10000 + ((code - 0xd800) << 10) + low - 0xdc00;
                }
                char::from_u32(code).ok_or(BAD_JSON)?
            }
            _ => return Err(BAD_JSON),
        })
    }

    fn string(&mut self) -> Read<Pair> {
        self.need(b'"')?;
        let start = self.used;
        loop {
            // An escape always decodes to fewer bytes than it took.
            match self.byte()? {
                b'"' => return Ok(pair(start, self.used)),
                0..=31 => return Err(BAD_JSON),
                b'\\' => {
                    let ch = self.escape()?;
                    self.used += ch.encode_utf8(&mut self.text[self.used..]).len();
                }
                b => {
                    self.text[self.used] = b;
                    self.used += 1;
                }
            }
        }
    }

    fn get(&self, key: Pair) -> &str {
        // The header was UTF-8, and the only bytes changed were escapes.
        core::str::from_utf8(&self.text[range(key)]).unwrap()
    }

    fn number(&mut self, why: &'static str) -> Read<u64> {
        if self.eat(b'0') {
            if matches!(self.rest, [b'0'..=b'9', ..]) {
                return Err(BAD_JSON);
            }
            return Ok(0);
        }
        let mut value = 0u64;
        if !matches!(self.rest, [b'1'..=b'9', ..]) {
            return Err(why);
        }
        while let [d @ b'0'..=b'9', rest @ ..] = self.rest {
            value = value
                .checked_mul(10)
                .and_then(|n| n.checked_add((d - b'0') as u64))
                .ok_or(why)?;
            self.rest = rest;
        }
        Ok(value)
    }

    fn shape(&mut self) -> Read<(u64, bool, usize)> {
        const WHY: &str = "tensor shape must be an array of non-negative whole numbers";
        self.eat(b'[').then_some(()).ok_or(WHY)?;
        let mut elements = 1u64;
        let mut empty = false;
        let mut dims = 0;
        let mut rank = u64::MAX;
        if !self.eat(b']') {
            loop {
                let d = self.number(WHY)?;
                empty |= d == 0;
                elements = elements
                    .checked_mul(d.max(1))
                    .ok_or("tensor shape overflows")?;
                // Only the two matrix axes count, even for a convolution.
                if dims < 2 {
                    rank = rank.min(d);
                }
                dims += 1;
                if self.eat(b']') {
                    break;
                }
                self.need(b',')?;
            }
        }
        let rank = if dims >= 2 && !empty {
            rank as usize
        } else {
            0
        };
        Ok((elements, empty, rank))
    }

    fn offsets(&mut self, data: usize) -> Read<Pair> {
        const WHY: &str = "tensor data_offsets must be two non-negative whole numbers";
        self.eat(b'[').then_some(()).ok_or(WHY)?;
        let start = self.number(WHY)?;
        self.eat(b',').then_some(()).ok_or(WHY)?;
        let end = self.number(WHY)?;
        self.eat(b']').then_some(()).ok_or(WHY)?;
        if end < start {
            return Err("tensor data_offsets end before they start");
        }
        if end > data as u64 {
            return Err("tensor data_offsets run past the end of the file");
        }
        Ok(pair(start as usize, end as usize))
    }

    fn tensor(&mut self, data: usize) -> Read<(Pair, usize)> {
        let (mut bits, mut shape, mut offsets) = (None, None, None);
        self.need(b'{')?;
        if !self.eat(b'}') {
            loop {
                let key = self.string()?;
                self.need(b':')?;
                match self.get(key) {
                    "dtype" if bits.is_none() => {
                        let ty = self.string().map_err(|_| "invalid tensor dtype string")?;
                        bits = Some(match self.get(ty) {
                            "F4" => 4,
                            "F6_E2M3" | "F6_E3M2" => 6,
                            "BOOL" | "U8" | "I8" | "F8_E4M3" | "F8_E5M2" | "F8_E8M0"
                            | "F8_E4M3FNUZ" | "F8_E5M2FNUZ" => 8,
                            "U16" | "I16" | "F16" | "BF16" => 16,
                            "U32" | "I32" | "F32" => 32,
                            "U64" | "I64" | "F64" | "C64" => 64,
                            _ => return Err("unknown safetensors dtype"),
                        });
                    }
                    "shape" if shape.is_none() => shape = Some(self.shape()?),
                    "data_offsets" if offsets.is_none() => offsets = Some(self.offsets(data)?),
                    "dtype" | "shape" | "data_offsets" => return Err("duplicate tensor field"),
                    _ => return Err("unknown field in a tensor descriptor"),
                }
                if self.eat(b'}') {
                    break;
                }
                self.need(b',')?;
            }
        }
        let bits = bits.ok_or("tensor has no dtype")?;
        let (elements, empty, rank) = shape.ok_or("tensor has no shape")?;
        let offsets = offsets.ok_or("tensor has no data_offsets")?;
        // Even an empty tensor's non-zero axes must fit in a stride.
        let size = elements.checked_mul(bits).ok_or("tensor size overflows")?;
        let size = if empty { 0 } else { size };
        if size % 8 != 0 {
            return Err("tensor shape and dtype do not make a whole number of bytes");
        }
        if size != range(offsets).len() as u64 * 8 {
            return Err("tensor data_offsets do not match its dtype and shape");
        }
        Ok((offsets, rank))
    }

    fn metadata(&mut self, fields: &mut [[Pair; 2]]) -> Read<usize> {
        const WHY: &str = "__metadata__ must be a JSON object of strings";
        self.eat(b'{').then_some(()).ok_or(WHY)?;
        if self.eat(b'}') {
            return Ok(0);
        }
        let mut count = 0;
        loop {
            let key = self.string()?;
            self.need(b':')?;
            let value = self.string().map_err(|_| WHY)?;
            *fields.get_mut(count).ok_or(BAD_JSON)? = [key, value];
            count += 1;
            if self.eat(b'}') {
                break;
            }
            self.need(b',')?;
        }
        Ok(count)
    }
}

// A row for each tensor (name, data range, matrix rank), one for each
// metadata entry (key, value). The sandbox has byte buffers, no allocator.
struct Index<'a> {
    text: &'a str,
    tensors: &'a [[Pair; 3]],
    fields: &'a [[Pair; 2]],
}

impl Index<'_> {
    fn check_names(&self) -> Read<()> {
        let name = |key| &self.text[range(key)];
        if self
            .tensors
            .windows(2)
            .any(|w| name(w[0][0]) == name(w[1][0]))
        {
            return Err("duplicate tensor name");
        }
        if self
            .fields
            .windows(2)
            .any(|w| name(w[0][0]) == name(w[1][0]))
        {
            return Err("duplicate key in __metadata__");
        }
        Ok(())
    }
}

impl Header<'_> {
    fn space(&self) -> usize {
        // A tensor takes at least 48 bytes of JSON. Each metadata entry
        // needs at least six, and one colon. A large thumbnail takes only
        // its own size in scratch, not a table full of entries.
        let n = self.json.len();
        let fields = self.json.iter().filter(|&&b| b == b':').count().min(n / 6);
        n + n / 2 + fields * 16
    }

    fn read<'a>(&self, scratch: &'a mut [u8]) -> Read<Index<'a>> {
        let size = self.json.len();
        let (text, index) = scratch.split_at_mut(size);
        let (rows, fields) = index.split_at_mut(size / 2);
        let rows = rows.as_chunks_mut::<8>().0.as_chunks_mut::<3>().0;
        let fields = fields.as_chunks_mut::<8>().0.as_chunks_mut::<2>().0;
        let mut j = Json::new(self.json, text);
        j.need(b'{')?;
        let mut entries = None;
        let mut count = 0;
        if !j.eat(b'}') {
            loop {
                let name = j.string()?;
                j.need(b':')?;
                if j.get(name) == "__metadata__" {
                    if entries.is_some() {
                        return Err("duplicate __metadata__ in the safetensors header");
                    }
                    entries = Some(j.metadata(fields)?);
                } else {
                    let (offsets, rank) = j.tensor(self.data)?;
                    *rows.get_mut(count).ok_or(BAD_JSON)? =
                        [name, offsets, (rank as u64).to_be_bytes()];
                    count += 1;
                }
                if j.eat(b'}') {
                    break;
                }
                j.need(b',')?;
            }
        }
        if !j
            .rest
            .iter()
            .all(|&b| matches!(b, b' ' | b'\n' | b'\r' | b'\t'))
        {
            return Err("extra bytes after the safetensors header JSON");
        }
        let rows = &mut rows[..count];
        // JSON key order need not be file order.
        rows.sort_unstable_by_key(|row| row[1]);
        let mut end = 0;
        for row in rows.iter() {
            let span = range(row[1]);
            if span.start < end {
                return Err("tensor data_offsets overlap");
            }
            if span.start > end {
                return Err("gap between tensor data_offsets");
            }
            end = span.end;
        }
        if end != self.data {
            return Err("tensor data_offsets leave unused bytes at the end of the file");
        }
        let used = j.used;
        let text = core::str::from_utf8(&text[..used]).map_err(|_| BAD_JSON)?;
        let fields = &mut fields[..entries.unwrap_or(0)];
        rows.sort_unstable_by_key(|row| &text[range(row[0])]);
        fields.sort_unstable_by_key(|row| &text[range(row[0])]);
        let index = Index {
            text,
            tensors: rows,
            fields,
        };
        index.check_names()?;
        Ok(index)
    }
}

pub struct State;

#[derive(Default)]
struct Layers {
    count: usize,
    rank: usize,
    varies: bool,
    no_rank: bool,
}

impl Layers {
    fn add(&mut self, parts: u8, rank: usize) -> Read<()> {
        if parts != 0b1111 {
            return Err("incomplete LoRA layer, expected paired weights with the same name");
        }
        self.count += 1;
        if rank == 0 {
            self.no_rank = true;
        } else {
            self.varies |= self.rank != 0 && self.rank != rank;
            self.rank = self.rank.max(rank);
        }
        Ok(())
    }
}

impl<'a> Index<'a> {
    fn field(&self, key: &str) -> Option<&'a str> {
        let i = self
            .fields
            .binary_search_by_key(&key, |row| &self.text[range(row[0])])
            .ok()?;
        let value = &self.text[range(self.fields[i][1])];
        (!value.trim().is_empty()).then_some(value)
    }

    fn layers(&self) -> Read<Layers> {
        let mut layers = Layers::default();
        let (mut current, mut parts, mut rank) = (None, 0, 0);
        for &[name, _, size] in self.tensors {
            let name = &self.text[range(name)];
            let key = name.strip_suffix(".weight").unwrap_or(name);
            let key = key.strip_suffix(".default").unwrap_or(key);
            let (prefix, tail) = key.rsplit_once('.').unwrap_or(("", key));
            let dotted = matches!(
                prefix.rsplit('.').next(),
                Some("lora" | "lora_linear_layer")
            ) || prefix.ends_with("_lora");
            // Each side occupies two bits. A LyCORIS side can itself
            // be split into factors a and b. Only down/A or a b factor
            // supplies a rank. Ignore alpha, biases, DoRA scales, etc.
            let (family, bits, down) = match tail {
                "lora_A" => ("peft", 0b0011, true),
                "lora_B" => ("peft", 0b1100, false),
                "lora_down" => ("kohya", 0b0011, true),
                "lora_up" => ("kohya", 0b1100, false),
                "down" if dotted => ("diffusers", 0b0011, true),
                "up" if dotted => ("diffusers", 0b1100, false),
                "lokr_w1" => ("lokr", 0b0011, false),
                "lokr_w2" => ("lokr", 0b1100, false),
                "lokr_w1_a" => ("lokr", 0b0001, false),
                "lokr_w1_b" => ("lokr", 0b0010, true),
                "lokr_w2_a" => ("lokr", 0b0100, false),
                "lokr_w2_b" => ("lokr", 0b1000, true),
                "hada_w1_a" => ("loha", 0b0001, false),
                "hada_w1_b" => ("loha", 0b0010, true),
                "hada_w2_a" => ("loha", 0b0100, false),
                "hada_w2_b" => ("loha", 0b1000, true),
                _ => continue,
            };
            let layer = (prefix, family, &name[key.len()..]);
            if current != Some(layer) {
                if current.is_some() {
                    layers.add(parts, rank)?;
                }
                current = Some(layer);
                parts = 0;
                rank = 0;
            }
            let size = u64::from_be_bytes(size) as usize;
            if size == 0 {
                return Err("a LoRA weight needs at least two non-empty dimensions");
            }
            if parts & bits != 0 {
                return Err("duplicate factors for one LoRA weight");
            }
            parts |= bits;
            if down {
                rank = rank.max(size);
            }
        }
        if current.is_none() {
            return Err("not a LoRA, no LoRA tensor names in this safetensors file");
        }
        layers.add(parts, rank)?;
        Ok(layers)
    }
}

// Match a whole architecture or checkpoint basename. Neither a title
// nor a family name such as "flux.1" distinguishes dev from schnell.
fn base_id(value: &str) -> Option<&'static str> {
    let value = value.trim();
    let value = value
        .rsplit_once('/')
        .filter(|(_, suffix)| suffix.eq_ignore_ascii_case("lora"))
        .map_or(value, |(base, _)| base);
    let name = value.rsplit(['/', '\\']).next()?;
    let name = name
        .rsplit_once('.')
        .filter(|(_, ext)| ext.eq_ignore_ascii_case("safetensors"))
        .map_or(name, |(stem, _)| stem);
    let mut buf = [0; 80];
    let normalized = buf.get_mut(..name.len())?;
    for (out, b) in normalized.iter_mut().zip(name.bytes()) {
        *out = match b {
            b'.' | b'_' => b'-',
            _ => b.to_ascii_lowercase(),
        };
    }
    let name = core::str::from_utf8(normalized).ok()?;
    Some(match name {
        "flux1-dev" | "flux-1-dev" => "flux-1-dev",
        "flux1-schnell" | "flux-1-schnell" => "flux-1-schnell",
        "flux2-dev" | "flux-2-dev" => "flux-2-dev",
        "flux-2-klein-4b" | "flux2-klein-4b" | "flux-2-klein-base-4b" | "flux2-klein-base-4b" => {
            "flux-2-klein-4b"
        }
        "flux-2-klein-9b" | "flux2-klein-9b" | "flux-2-klein-base-9b" | "flux2-klein-base-9b" => {
            "flux-2-klein-9b"
        }
        "qwen-image" => "qwen-image",
        "qwen-image-edit" => "qwen-image-edit",
        "stable-diffusion-xl-v1-base"
        | "stable-diffusion-xl-base-1-0"
        | "sd-xl-base-1-0"
        | "sdxl-base-v1-0"
        | "sdxl-1-0"
        | "sdxl" => "sdxl",
        "stable-diffusion-v1" | "sd-v1" => "sd-1",
        "stable-diffusion-v1-5" | "sd-1-5" | "v1-5-pruned-emaonly" => "sd-1.5",
        "stable-diffusion-v2-512" => "sd-2-512",
        "stable-diffusion-v2-768-v" => "sd-2-768-v",
        "sd-2-1" | "stable-diffusion-2-1" => "sd-2.1",
        _ => return None,
    })
}

impl<'a> Json<'a> {
    // AI Toolkit writes exactly {"1_word":{"word":1}} for a trigger.
    // Ordinary kohya tag counts are captions and tell us no trigger.
    fn trigger(mut self) -> Read<&'a str> {
        self.need(b'{')?;
        let folder = self.string()?;
        self.need(b':')?;
        self.need(b'{')?;
        let tag = self.string()?;
        self.need(b':')?;
        self.need(b'1')?;
        self.need(b'}')?;
        self.need(b'}')?;
        if self.get(folder).strip_prefix("1_") != Some(self.get(tag))
            || !self.rest.trim_ascii().is_empty()
        {
            return Err(BAD_JSON);
        }
        Ok(core::str::from_utf8(&self.text[range(tag)]).unwrap())
    }

    // Diffusers puts the PEFT configuration in a string. Only an explicit
    // model id at its top level can tell us the base. Walk past other
    // values (lists and nested options) without looking inside for clues.
    fn adapter_base(mut self) -> Option<&'static str> {
        self.need(b'{').ok()?;
        let mut found = None;
        loop {
            let key = self.string().ok()?;
            self.need(b':').ok()?;
            let model = matches!(
                self.get(key),
                "base_model_name_or_path"
                    | "unet.base_model_name_or_path"
                    | "transformer.base_model_name_or_path"
            );
            if model {
                self.rest = self.rest.trim_ascii_start();
                if let Some(rest) = self.rest.strip_prefix(b"null") {
                    self.rest = rest;
                } else {
                    let text = self.string().ok()?;
                    let id = base_id(self.get(text))?;
                    if found.is_some_and(|was| was != id) {
                        return None;
                    }
                    found = Some(id);
                }
            } else {
                let mut depth = 0usize;
                loop {
                    match self.rest.first()? {
                        b',' | b'}' if depth == 0 => break,
                        b'"' => {
                            self.string().ok()?;
                            continue;
                        }
                        b'[' | b'{' => depth += 1,
                        b']' | b'}' => depth = depth.checked_sub(1)?,
                        _ => {}
                    }
                    self.rest = &self.rest[1..];
                }
            }
            if self.eat(b'}') {
                return found.filter(|_| self.rest.trim_ascii().is_empty());
            }
            self.need(b',').ok()?;
        }
    }
}

fn inspect(p: &Ports, file: &[u8]) -> Read<()> {
    if file.is_empty() {
        return Err("give file a LoRA in a safetensors file");
    }
    if file.len() > MAX_FILE {
        return Err("LoRA file is too large, the limit is 700 MiB");
    }
    let h = header(file)?;
    // Use the job's output arena for scratch. Replace this temporary
    // output with the original file on success and nothing on error.
    let scratch = |len| p.new_bytes(OUT_LORA, len);
    let index = h.read(scratch(h.space()))?;
    let layers = index.layers()?;
    // The first usable field wins, independent of JSON key order.
    let base = [
        "modelspec.architecture",
        "ss_base_model_version",
        "ss_sd_model_name",
        "ss_base_model",
        "base_model",
        "base_model_name_or_path",
        "arch",
    ]
    .iter()
    .filter_map(|key| index.field(key))
    .find_map(base_id)
    .or_else(|| {
        let adapter = index.field("lora_adapter_metadata")?;
        Json::new(adapter.as_bytes(), scratch(adapter.len())).adapter_base()
    })
    .unwrap_or("unknown");
    let trigger = [
        "modelspec.trigger_phrase",
        "ss_trigger_word",
        "ss_trigger_phrase",
        "trigger_word",
    ]
    .iter()
    .find_map(|key| index.field(key))
    .or_else(|| {
        let tags = index.field("ss_tag_frequency")?;
        Json::new(tags.as_bytes(), scratch(tags.len()))
            .trigger()
            .ok()
    })
    .unwrap_or("");
    let licence = [
        "modelspec.license",
        "ss_base_model_license",
        "ss_license",
        "base_model_license",
        "license",
    ]
    .iter()
    .find_map(|key| index.field(key))
    .unwrap_or("");
    p.set_text(OUT_BASE, base);
    p.set_text(OUT_TRIGGER, trigger);
    p.set(OUT_RANK, layers.rank as f32);
    p.set_text(OUT_LICENCE, licence);
    p.new_bytes(OUT_LORA, file.len()).copy_from_slice(file);

    // The text ports keep the full strings, even a multi-line licence.
    fn short(s: &str) -> &str {
        let line = s.trim().split(char::is_control).next().unwrap_or("");
        line.char_indices()
            .nth(100)
            .map_or(line, |(n, _)| &line[..n])
    }
    let title = short(index.field("modelspec.title").unwrap_or(""));
    let title_label = if title.is_empty() { "" } else { "\ntitle " };
    let trigger = if trigger.is_empty() {
        "not stated"
    } else {
        short(trigger)
    };
    let licence = if licence.is_empty() {
        "of the base not stated"
    } else {
        short(licence)
    };
    let varies = if layers.varies {
        "\nrank varies across layers, showing the largest"
    } else {
        ""
    };
    let full = if layers.no_rank {
        "\nLoKr has full factors with no down weight to measure"
    } else {
        ""
    };
    let plural = if layers.count == 1 { "" } else { "s" };
    p.write(
        OUT_SAID,
        format_args!(
            "LoRA for {base}, rank {}, {} layer{plural}, {:.2} MB{title_label}{title}\n\
             trigger {trigger}\nlicence {licence}{varies}{full}",
            layers.rank,
            layers.count,
            file.len() as f64 / 1e6
        ),
    );
    Ok(())
}

pub fn process(_: &mut State, p: &Ports) {
    if let Err(why) = inspect(p, p.bytes(IN_FILE)) {
        p.new_bytes(OUT_LORA, 0);
        p.set_text(OUT_SAID, why);
    }
}
