#!/bin/sh
# Builds every sound again: all.sh <folder of the recordings>. README.md says
# where they come from. Needs Rust, and Python with numpy, scipy and soundfile.
set -e
here=$(cd "$(dirname "$0")" && pwd)
from=$1
python=${PYTHON:-python3}
CARGO_TARGET_DIR=${CARGO_TARGET_DIR:-$from/encode-target}
export CARGO_TARGET_DIR
cargo build --release --quiet --manifest-path "$here/../encode/Cargo.toml"
export OJ_ENCODE="$CARGO_TARGET_DIR/release/encode"
cd "$here"
find .. -maxdepth 1 -type f -name "????????????????????????????????????????????????????????????????" -delete
"$python" piano.py "$from/src/sal/SalamanderGrandPianoV3_44.1khz16bit"
"$python" drums.py "$from/src/virt" "$from/src/vcsl/VCSL-1.2.2-RC"
"$python" brushes.py "$from/../sfzinstruments/karoryfer.swirly-drums"
"$python" instruments.py "$from"
"$python" kinds.py
