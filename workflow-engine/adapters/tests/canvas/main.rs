// SPDX-License-Identifier: Apache-2.0
//! The canvas server on a loopback port, with the fake harness and a temporary project. A test here can start a
//! process (the holder of a lock), so every test runs one at a time.

#[path = "../common/mod.rs"]
mod common;

mod create;
mod events;
mod events_store;
mod gates;
mod helpers;
mod http;
mod kept_workflow;
mod library;
mod open;
mod resume;
mod run_helpers;
mod run_outputs;
mod runs;
mod session;
mod stage_output;
mod start;
mod stop;
mod trust;
mod typed_input;
#[cfg(feature = "preview-slice-7")]
mod uses;
mod waiting;
mod workflow;
