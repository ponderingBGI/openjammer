# OpenJammer Plugin Exception, version 1.1

> **STATUS: IN EFFECT.** OpenJammer is licensed under **AGPL-3.0-only WITH the OpenJammer Plugin
> Exception** ([LICENSE](LICENSE) + this file). In any conflict, [LICENSE](LICENSE) and this file
> control over the plain-language explainer in [LICENSING.md](LICENSING.md). **This is not legal advice.**
>
> *What it is for:* the AGPL keeps the **instrument** strongly copyleft. This Exception makes
> **plugins, including paid and proprietary ones, legal**. In OpenJammer a node type is called a
> **kind**. Version 1.0 defined a plugin by parts of an engine that is deleted; version 1.1
> defines it by the way kinds are written now.

---

This Exception is an additional permission under section 7 of the GNU Affero General Public
License, version 3 ("AGPLv3"), the license under which OpenJammer is distributed. The copyright
holders grant it for the Covered Work as distributed in the project's official repository. Any
recipient may remove it from a copy they convey, as section 7 allows.

## 0. Definitions

**"The Covered Work"** means the OpenJammer engine and application as distributed by the copyright
holders under AGPLv3. It includes every crate in `core/`, the interface in `src/`, the desktop
shell in `src-tauri/`, and the kinds that come with OpenJammer (`core/kinds/` and
`core/oj/host/`), called "Shipped Kinds".

**"The Plugin Interface"** means, and is limited to:

1. the text formats that describe a kind, a patch and an add-on (`kind.oj`, `patch.oj`, `addon.oj`);
2. the names a kind's Rust source is written against, namely the contents of
   `core/oj/src/kind_prelude.rs` and the constants the engine generates from `kind.oj`;
3. the signal language of `kind.sig`;
4. the exports of a kind's WebAssembly module, described in `docs/code-node-abi.md`;
5. the messages between the engine and a worker over standard input and output, described in
   `core/README.md`; and
6. any other header or interface file the Covered Work publishes for authors of kinds and says is
   part of the Plugin Interface.

The Plugin Interface includes no other source of the Covered Work. In particular it does not
include the engine, the compiler of `kind.sig`, or the source of any Shipped Kind. Naming a surface
here promises nothing about its stability.

**"A Plugin"** is an Independent Module that provides a node to the Covered Work, or runs as part
of such a node, and interacts with the Covered Work solely through the Plugin Interface or through
a plugin format named in (d). It takes any of these forms, as source, compiled, or frozen with a
patch:

- **(a)** a kind written in Rust (`kind.rs`) or in the signal language (`kind.sig`);
- **(b)** a kind made of a patch (`patch.oj`);
- **(c)** a worker, a separate program that a kind starts;
- **(d)** a CLAP, VST3 or AU plugin loaded by the Covered Work's plugin host.

**"Independent Module"** means a module that (1) is not derived from or based on the Covered Work,
and (2) does not copy a substantial portion of any source of the Covered Work other than the Plugin
Interface. Both conditions must hold. Naming a Shipped Kind in a patch, setting its values and
wiring its ports does not make that patch derived from the Shipped Kind.

## 1. Grant of additional permission

The copyright holders give you permission to use the Plugin Interface in source and binary forms in
your Plugin, and to link or combine your Plugin with the Covered Work and convey the resulting
combination, regardless of the license terms of your Plugin and even if doing so would otherwise
violate the terms of the AGPLv3. You may convey such a combination under terms of your choice,
including proprietary and commercial terms, consistent with the licensing of your Plugin, provided
that for each Independent Module so combined you also meet the terms and conditions of the license
of that module.

## 2. Everything else stays copyleft

This Exception grants no permission to copy any source of the Covered Work other than the Plugin
Interface. A work that copies a substantial portion of that other source, or is otherwise derived
from or based on the Covered Work, is not a Plugin and must be licensed in its entirety under the
AGPLv3. A modified or repackaged OpenJammer engine or application is never a Plugin. A modified
copy of a Shipped Kind is never a Plugin.

A frozen patch or an add-on may hold Plugins and Shipped Kinds side by side. The Shipped Kinds in
it remain under the AGPLv3, and the Plugins in it remain under their own terms.

## 3. No weakening of copyleft on the Covered Work

The availability of this Exception does not imply that the Covered Work, or any modified version of
it, is exempt from the AGPLv3. Conveying a modified Covered Work, as opposed to an Independent
Module combined with it, remains fully governed by the AGPLv3, including section 13.

## 4. Network use

An Independent Module combined with the Covered Work under this Exception does not, by virtue of
that combination alone, become part of the Covered Work's Corresponding Source under sections 1 and
13 of the AGPLv3. Operating a network service with the Covered Work does not, under this Exception,
oblige you to offer the source of independent Plugins to remote users. Your section 13 obligation
continues to cover the Covered Work and your modifications to it in full.

## 5. Compiled and generated kinds

A kind is not a work based on the Covered Work merely because the Covered Work's tools compiled it,
or because its in-app authoring or AI tools wrote it. Where those tools place some of the Covered
Work's own code in a compiled kind, such as `kind_prelude.rs`, generated constants, entry points, or
routines the `kind.sig` compiler emits, the copyright holders permit you to convey that code as part
of the kind under the terms you choose for the kind. This permission does not extend to the source
of a Shipped Kind that a tool has copied or adapted.

## 6. Extension and removal

If you modify the Covered Work, you may extend this Exception to your version, but you are not
obligated to do so. If you do not wish to do so, delete this Exception statement from your version.

---

*Patterned on the GNU Classpath Exception and the GCC Runtime Library Exception.*
