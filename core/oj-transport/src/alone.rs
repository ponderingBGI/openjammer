//! In place of `lead.rs` where nothing leads a transport, as in a page: a
//! transport that follows a clock cannot be made there, and nothing of it is
//! built.

use crate::{Command, Settings, Sink, Transport};

/// What a transport that follows a clock keeps: there is none.
#[derive(Debug, Clone)]
pub(crate) enum Led {}

impl Led {
    pub(crate) fn anew(self) -> Led {
        match self {}
    }

    pub(crate) fn between(&self) -> f64 {
        match *self {}
    }

    pub(crate) fn went(&mut self, _: f64) {
        match *self {}
    }
}

impl Transport {
    pub(crate) fn let_go(&mut self) {}

    pub(crate) fn take_lead(&mut self, _: &mut Settings) {}

    pub(crate) fn wish_for(&mut self, _: &Settings) {}

    pub(crate) fn keep_up(&mut self, _: usize) {}

    pub(crate) fn apply_led(&mut self, _: Command, _: f64) -> bool {
        false
    }

    pub(crate) fn jump_due(&self, _: usize, _: usize) -> Option<(f64, usize)> {
        None
    }

    pub(crate) fn jump(&mut self, _: f64) {}

    pub(crate) fn wait(&mut self, _: f64, _: i64, _: usize, end: usize, _: &mut dyn Sink) -> usize {
        end
    }
}
