//! ComfyUI workflows as kinds.
//!
//! A workflow somebody made in ComfyUI is a node in Openjammer: this crate
//! reads the workflow as ComfyUI saves it ([`graph`]) and finds the sockets
//! such a node has ([`face`]). It talks to nobody: what asks a server and
//! runs a workflow on it is in `oj`.

pub mod face;
pub mod graph;
