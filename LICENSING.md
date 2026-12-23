# Licensing — plain language

> **Status: IN EFFECT.** OpenJammer is licensed under **AGPL-3.0-only WITH the OpenJammer Plugin
> Exception** — the AGPL ([LICENSE](LICENSE)) plus the active **Plugin Exception**
> ([LICENSE-EXCEPTION.md](LICENSE-EXCEPTION.md)) that makes proprietary/paid plugins legal. **In any
> conflict, [LICENSE](LICENSE) + [LICENSE-EXCEPTION.md](LICENSE-EXCEPTION.md) control over this
> explainer. This is not legal advice;** an attorney review is a welcome, non-blocking safety net.

## TL;DR

- **The instrument is AGPL-3.0.** Fork the OpenJammer engine or app and your fork stays AGPL — no
  closed superset can undercut the commons.
- **Plugins are legal under any license, including paid/proprietary** — via the OpenJammer
  Plugin Exception. This is the deliberate, considered divergence from VCV Rack, whose exception only
  frees *free* plugins.
- **Your projects, sounds, recordings, and performances are yours.** Copyleft covers the *code*, not
  the *works you make* with it.

## 1. Why AGPL + an exception

The two beliefs decide it. *A minimal core made infinite by everyone* needs a legal path for a
community — including commercial creators — to build on the core. *No wall* means money may never gate
the instrument's depth or authoring. So: **strong copyleft on the instrument** (the commons is
protected — the lesson of VCV Rack's BSD era, where a paid, IP-infringing clone *plugin* ("Floats")
forced its move to GPL and a closed commercial *app fork* ("miRack") shipped legally from the
permissive code, between them threatening a 100+ developer community), and **a freely-granted plugin
exception** so a paid creator economy is legal. The exception is patterned on the GNU Classpath + GCC
Runtime Library exceptions (unconditional "under terms of your choice"), not VCV's free-only grant.

## 2. What the exception covers

A **Plugin** is one of these, written by you and not copied from ours:

- a **kind** (a node type) in **Rust** (`kind.rs`) or in the **signal language** (`kind.sig`);
- a kind made of a **patch** (`patch.oj`);
- a **worker**, a program of its own that a kind starts;
- a **CLAP, VST3 or AU** plugin that OpenJammer hosts.

**The kinds that come with OpenJammer are part of the instrument, not plugins.**

## 3. The boundary, for people who make nodes

| What you do | May you sell it closed? |
|---|---|
| Write a kind from scratch, in Rust or `kind.sig` | Yes |
| Have the assistant in OpenJammer write one | Yes, unless it is a changed copy of a shipped kind |
| Wire shipped kinds together into a kind of your own | Yes for your patch. The shipped kinds in it stay under the AGPL |
| Copy a shipped kind and change it | No, the result is under the AGPL |
| Write a worker | Yes |
| Make a CLAP, VST3 or AU plugin | Yes |
| Change the engine or the app | No, the result is under the AGPL |

Use only the **Plugin Interface**, which [LICENSE-EXCEPTION.md](LICENSE-EXCEPTION.md) §0 lists file by
file. A small file of ours is compiled into every Rust kind; you may pass it on under your own licence
(§5 there). A kind is passed on as source, or frozen with a patch, so a buyer can often still read it.

## 4. Commercial / paid plugins — yes

Explicitly **legal**. The marketplace revenue-share and plugin signing are a **separate contract**
(the marketplace Terms of Service), **not** a condition of the license. Money stays entirely off the
license, so the "no wall" belief holds.

## 5. For service operators (AGPL §13)

§13 bites only on a **modified, networked** build. Per tier:

- **Native desktop app** — inert (local, single-user). No §13 obligation.
- **Browser PWA / LAN collab** — ship an in-app **"Source" → the exact running git commit** link (no
  charge) plus the bundled AGPL + exception text. Wire the commit hash in at build time; ship this with
  the *first* networked build so §13 is never retrofitted.
- **Future hosted convenience services** (remote-proxy agent, collab relay) — these
  run a modified networked engine and **must publish their own modified Corresponding Source** (the
  anti-closed-fork guarantee for the service tier). Exception §4 clarifies that **independent plugins
  are not pulled into that source**. Architect each service around an *unmodified* engine where feasible,
  and **get a counsel opinion per service before it ships** (a service that builds other people's kinds
  would be the sharpest case).

## 6. For contributors — the irreversibility fix (closed)

Once outside contributions accumulate under bare copyleft, a project **cannot amend its exception or
relicense without every contributor's consent** — the trap that froze Linux on GPLv2 and forced VLC's
multi-year relicensing campaign. OpenJammer closes it *before* the first outside PR, while the tree is
still 100% steward-authored. [CONTRIBUTING.md](CONTRIBUTING.md) now requires, by the act of
contributing:

> *By contributing you certify the Developer Certificate of Origin (DCO 1.1) and agree your
> contributions are licensed under AGPL-3.0-only WITH the OpenJammer Plugin Exception
> ([LICENSE](LICENSE) + [LICENSE-EXCEPTION.md](LICENSE-EXCEPTION.md)), and you grant the project
> steward permission to license your contribution under that Exception and under future versions of
> that Exception adopted by the steward.*

This is enforced by a **DCO sign-off check** ([scripts/ci/sign-off.sh](scripts/ci/sign-off.sh), part of the merge gate).
The **"future versions" latitude** — *not* a broad proprietary CLA — is the load-bearing piece: it lets
a revised Exception ship **without** chasing unanimous consent, while granting the steward
**no** right to take the project proprietary. The narrow scope is deliberate: relicensing latitude
without the rug-pull power that erodes contributor trust.

## 7. Trademark — a supporting moat (the marketplace is the real one)

Because the exception *deliberately* permits commercial plugins and does **not** copyleft them, the
license is not what stops a closed competitor — so be honest about what the trademark does. It protects
the **name**, not the project: rename-forks (OpenTofu, Valkey, OpenSearch) show a determined competitor
can simply rebrand and still gain traction. The **durable** anti-fork moat is therefore the **two-sided
plugin-marketplace network effect plus maintainer and community trust** — the things a rename cannot
take. The trademark plays a real *supporting* role: "OpenJammer" + the logo are marks of the steward,
forks must rename, and nominative use ("for OpenJammer", "compatible with OpenJammer") is always fine.
Its genuine leverage point is a licensed **"Certified for OpenJammer" badge** (the Apple "Made for
iPhone" model) — distinct from free nominative use, granted only through the marketplace.
**Register the mark before marketplace launch.** See [TRADEMARK.md](TRADEMARK.md).

## 8. Your content is yours

Projects (`.oj` files), sounds, recordings, and performances you create with OpenJammer are yours. The
copyleft terms of the engine and application do not extend to the works you author or perform with it.
(The Blender-style promise — orthogonal to the code exception.)

## 9. Dependencies & third-party components

A dependency-license audit found the Rust tree **clean for AGPL distribution** — every dependency is
permissive or AGPL-compatible (wasmtime/cranelift Apache-2.0-WITH-LLVM-exception, clack/cpal/serde/Loro
all MIT-or-Apache, etc.); **no SSPL/BUSL/Commons-Clause/CC-BY-NC** present. What
cargo tooling can't see is listed by hand in [THIRD-PARTY-LICENSES.md](THIRD-PARTY-LICENSES.md), among it
**JUCE 8** (taken under its **AGPLv3** option — compatible), the **Steinberg VST3 SDK** (MIT) that comes
with it, and any bundled **`.sf2` soundfont** data (audit the specific asset). The
`deny.toml` license gate is now a **required** check (`supply-chain.yml`); because its allow-list is
exhaustive, the copyleft-poison licenses (SSPL / BUSL / Commons-Clause / CC-BY-NC) are denied by
omission. Generate the Part-A notice bundle with `just licenses` (cargo-about).

### JUCE-in-the-installer decision

**Keep JUCE as the default for the public binary installer** (its AGPLv3 option matches ours, so the
shipped VST3/AU/CLAP host is license-clean and needs no commercial JUCE seat), and **flip the
from-source / CI default to CLAP-only** (pure-Rust MIT `clack`): faster CI, no vendored-C++ burden, an
AGPL-JUCE-free build path for redistributors, and JUCE becomes an explicit opt-in capability rather than
an invisible default in every dev build. VST2 stays **owner-gated** (the Steinberg VST2 SDK is not freely
redistributable). *This is a build-config recommendation for owner ratification; it is not yet applied.*

## 10. SPDX / tooling

Keep `license = "AGPL-3.0-only"` in `Cargo.toml` (don't break `cargo-deny`/SPDX validators with a
non-standard id; an AGPL §7 additional permission is expressed out-of-band, not in the SPDX id). The
*effective* expression is the whole-license ref
**`LicenseRef-AGPL-3.0-only-WITH-OpenJammer-Plugin-Exception`** today (valid in SPDX 2.x; accepted by
`cargo-deny`/crates.io), migrating to **`AGPL-3.0-only WITH AdditionRef-OpenJammer-Plugin-Exception`**
once tooling supports SPDX 3.0's `AdditionRef-`. The form `... WITH LicenseRef-...` is **invalid** SPDX
(the right of `WITH` must be a registered exception id), so it is deliberately not used. Scanners may
flag "AGPL with unknown exception" — friction, not a defect.

## 11. Not legal advice

Everything above and in [LICENSE-EXCEPTION.md](LICENSE-EXCEPTION.md) was drafted carefully but is **not
legal advice**. The contributor "future versions" grant (§6) means a revision a lawyer suggests ships
without asking every contributor.

---

## Appendix: questions for a lawyer

1. Does the grant in §1 of the Exception reach every form in its §0, (a) to (d), and does it validly
   allow closed, paid kinds under AGPLv3 section 7?
2. `kind_prelude.rs` is compiled into every Rust kind. Is §5 enough to free the finished module?
3. Is a patch that names and wires Shipped Kinds an independent work, as §0 says?
4. When a frozen patch holds AGPL kinds and a closed kind side by side, does §2 keep them apart
   clearly enough?
5. The Plugin Interface names files and documents in the repository. Is that precise enough when those
   files change?
6. VST3 and AU plugins load in a host that also contains JUCE, taken under the AGPLv3. OpenJammer can
   grant no exception for JUCE's code. Does that limit closed plugins in that host?
7. Does the contributors' grant for future versions ([CONTRIBUTING.md](CONTRIBUTING.md)) cover adopting
   version 1.1?
8. Copies already handed out carry version 1.0. Is a changeover note needed?
9. §4 (network use) is untested in court. Does it hold?
10. **Trademark:** register "OpenJammer" and the logo before a marketplace launch
    ([TRADEMARK.md](TRADEMARK.md)).
11. **Each hosted service** needs its own look at AGPL §13 before it ships.
12. **Marketplace:** are its Terms of Service, not the license, the right place for revenue share and
    signing?
