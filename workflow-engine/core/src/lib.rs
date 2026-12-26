// SPDX-License-Identifier: Apache-2.0
//! The workflow file format, its checks, the stage prompt and the runner.
//!
//! This crate does no IO. `tests/purity.rs` fails the build if it reads a file, opens a socket, starts a process,
//! reads the environment, the clock or a random source, or depends on a crate outside its allow list.

#![forbid(unsafe_code)]

pub mod check;
mod check_data;
mod check_gate;
mod check_uses;
pub mod checks;
pub mod diagnostic;
pub mod events;
pub mod evidence;
pub mod input;
pub mod json;
pub mod keys;
pub mod limits;
pub mod model;
pub mod ports;
pub mod prompt;
pub mod reference;
pub mod report;
pub mod resolve;
pub mod result;
pub mod rules;
pub mod run;
pub mod runner;
pub mod source;
pub mod source_map;
pub mod template;
pub mod time;
pub mod trust;
mod used;
pub mod verify;
pub mod view;
pub mod yaml;

pub use check::{check_text, Checked};
pub use diagnostic::{Code, Diagnostic, Severity};
pub use keys::{is_honored, Slice, BUILD_SLICE, SKIPPED_SLICES};
pub use model::{Gate, GateKind, Workflow, USES_NOT_RUN};
pub use prompt::{
    rendered_runner_prompt_in_pass, runner_prompt, stage_prompt, stage_prompt_in_pass,
    RepeatContext,
};
pub use reference::{parse_reference, Reference, ReferenceError};
pub use resolve::{Place, Reach, Resolution, Resolved, Resolver};
pub use result::{parse_result, Reason, StageResult};
pub use source::{read_workflow_text, WorkflowSource};
