"""Writes the kinds of the instruments (`core/kinds/instrument.*`), SOURCES.md
and the credits that ship with every build, for the sounds that lie in `core/sounds`."""

import struct

from pack import SOUNDS

KINDS = SOUNDS.parent / "kinds"
# The sound's name, the kind, what it is, its room (how much, how big) and
# its keys as people name them.
INSTRUMENTS = [
    ("piano", "piano", "A concert grand, a Yamaha C5", 0.10, 0.45, "A0 to C8"),
    ("cp80", "electric-grand", "An electric grand, a Yamaha CP80", 0.10, 0.45, "A0 to C8"),
    ("wurlitzer", "electric-piano", "An electric piano, a Wurlitzer EP200", 0.10, 0.45, "E1 to G7"),
    ("harpsichord", "harpsichord", "A French harpsichord", 0.15, 0.55, "B0 to D#6"),
    ("pipes", "pipe-organ", "A pipe organ, its stops open", 0.25, 0.85, "C1 to E7"),
    ("harmonica", "harmonica", "A chromatic harmonica", 0.12, 0.45, "A2 to D#7"),
    ("bass", "bass", "An electric bass, played with fingers", 0.0, 0.4, "B0 to C5"),
    ("upright", "double-bass", "A double bass, plucked", 0.08, 0.4, "B0 to G4"),
    ("guitar", "guitar", "An electric guitar, clean", 0.10, 0.45, "C2 to F#6"),
    ("steel", "acoustic-guitar", "An acoustic guitar with steel strings", 0.08, 0.4, "D2 to F#6"),
    ("nylon", "nylon-guitar", "A Spanish guitar with nylon strings", 0.10, 0.45, "D2 to F#6"),
    ("strings", "strings", "The strings of an orchestra, bowed", 0.22, 0.75, "D1 to E7"),
    ("pizzicato", "pizzicato", "The strings of an orchestra, plucked", 0.22, 0.75, "D1 to E7"),
    ("violin", "violin", "One violin, bowed with vibrato", 0.20, 0.7, "E3 to E7"),
    ("cello", "cello", "One cello, bowed", 0.20, 0.7, "C2 to C6"),
    ("brass", "brass", "Tuba, trombone and trumpet, from low to high", 0.18, 0.7, "E1 to F#6"),
    ("trumpet", "trumpet", "One trumpet with vibrato", 0.18, 0.7, "D3 to D#6"),
    ("horn", "french-horn", "One French horn", 0.22, 0.75, "F#1 to G#5"),
    ("flute", "flute", "One flute with vibrato", 0.20, 0.7, "A3 to D7"),
    ("oboe", "oboe", "One oboe with vibrato", 0.20, 0.7, "G3 to G#6"),
    ("clarinet", "clarinet", "One clarinet", 0.18, 0.7, "B2 to A6"),
    ("sax", "saxophone", "One tenor saxophone with vibrato", 0.15, 0.55, "G2 to F6"),
    ("harp", "harp", "A concert harp", 0.18, 0.7, "B0 to G#7"),
    ("vibraphone", "vibraphone", "A vibraphone, struck with soft mallets", 0.12, 0.5, "C3 to C7"),
    ("marimba", "marimba", "A marimba", 0.12, 0.5, "C2 to C7"),
    ("glockenspiel", "glockenspiel", "A glockenspiel", 0.15, 0.6, "E5 to D#8"),
    ("bells", "tubular-bells", "Tubular bells", 0.22, 0.8, "A3 to G5"),
    ("kalimba", "kalimba", "A kalimba from Kenya", 0.12, 0.45, "C3 to C7"),
    ("drums", "drums", "A drum kit and hand percussion, on the keys of General MIDI", 0.05, 0.35, "36 a kick, 38 a snare, 42 a closed hi-hat"),
    ("brushes", "brushes", "A drum kit played with brushes, on the keys of General MIDI", 0.10, 0.35, "36 a kick, 38 a tap on the snare, 37 a brush stirred, 42 a closed hi-hat"),
]
PORTS = [
    ("notes", "event note", "player.notes"),
    ("pedal", "value default=0 min=0 max=1", "player.pedal"),
    ("bend", "value default=0 min=-1 max=1", "player.bend"),
    ("transpose", "value default=0 min=-48 max=48 unit=semitones", "player.transpose"),
    ("touch", "value default=1 min=0 max=2", "player.touch"),
    ("tone", "value default=0 min=-1 max=1", "player.tone"),
    ("attack", "value default=0 min=0 max=10 unit=s", "player.attack"),
    ("release", "value default=1 min=0.05 max=20 unit=x", "player.release"),
    ("room", "value default={room} min=0 max=1", "space.mix"),
    ("level", "value default=1 min=0 max=4 unit=x", "player.level"),
]


def credits():
    """Each sound there is: its credit, its hash and its size."""
    out = {}
    for path in SOUNDS.iterdir():
        if len(path.name) == 64:
            data = path.read_bytes()
            at, size = struct.unpack("<II", data[36:44])
            name, credit = data[at : at + size].decode().split("\n", 1)
            out[name] = (path.name, credit, len(data))
    return out


def main():
    there = credits()
    rows, notices = [], []
    for sound, kind, about, room, size, keys in INSTRUMENTS:
        name, credit, length = there.pop(sound)
        folder = KINDS / f"instrument.{kind}"
        folder.mkdir(exist_ok=True)
        lines = [f"kind instrument.{kind}"]
        for port, what, to in PORTS:
            lines.append(f"in  {port:9} {what.format(room=f'{room:g}'):52} -> {to}")
        lines.append(f"out audio     {'stream':52} <- space.audio")
        (folder / "kind.oj").write_text("\n".join(lines) + "\n")
        (folder / "patch.oj").write_text(
            f"# {about}, in a room.\n"
            f"node player audio.multisample sound=blob:{name}:{sound}\n"
            f"node space  audio.reverb size={size:g} damping=0.55\n\n"
            "wire player.audio -> space.audio\n")
        drums = kind == "drums"
        (folder / "README.md").write_text(
            f"# instrument.{kind}\n\n{about}, recorded.\n\n"
            f"```\nnode keys keys.in\nnode it   instrument.{kind}\nnode out  audio.out\n\nwire keys.notes -> it.notes\nwire it.audio   -> out.audio\n```\n\n"
            + (f"- Its keys: {keys}, and the rest of General MIDI's drums. A closed hi-hat stops an open one. Hits ring to their end.\n" if drums else f"- It plays {keys}.\n")
            + "- `touch` is how much the strength of a key counts, `tone` makes it darker or brighter, `attack` fades notes in, `release` makes them die away faster or slower, and `room` is how much of the room is heard.\n"
            "- It is a kind made of a patch: [`audio.multisample`](../audio.multisample/README.md) with this sound, into [`audio.reverb`](../audio.reverb/README.md).\n"
            f"- The recordings: {credit}\n")
        rows.append(f"| `{name}` | [`instrument.{kind}`](../kinds/instrument.{kind}/README.md) | {length / 1e6:.1f} MB | {credit} |")
        notices.append(f"{about}: {credit}")
    if there:
        raise SystemExit(f"no kind plays {sorted(there)}")
    (SOUNDS / "SOURCES.md").write_text(
        "# Where the sounds come from\n\n"
        "Written by `make/kinds.py` from the credit inside each file. [make/README.md](make/README.md) says where to get the recordings and how to build the files again.\n\n"
        "| File | Played by | Size | Recordings and licence |\n|---|---|---|---|\n" + "\n".join(rows) + "\n")
    (SOUNDS.parents[1] / "public/licenses/instrument-sounds.txt").write_text(
        "The recorded instruments of Openjammer\n\n" + "\n".join(notices) + "\n")


main()
