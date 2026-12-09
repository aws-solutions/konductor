// SPDX-License-Identifier: Apache-2.0
'use strict';

// The --help text of `gc` (B-016). Raw template text: keep the \` escapes.
module.exports = `  node bench/runner/bench.js gc [--root DIR ...] [--older-than 7d] [--kind a,b] [--keep-last N] [--protect-file FILE] [--json] [--apply]
  node bench/runner/bench.js gc --adopt DIR --kind KIND [--apply]
  node bench/runner/bench.js gc --protect add PATH | --protect list [--protect-file FILE]
       (reclaims directories the bench made. Only a directory with a valid .bench-owner.json marker is ever a candidate. kinds: run-out, cache, cargo-target, scratch, archive,
       study-driver-dir. It lists each marked directory with kind, size, age, last change and why it is or is not eligible, and deletes nothing unless --apply is given.
       Default roots: /var/tmp and the system temp directory, scanned 3 levels deep; repeat --root to choose others. Default --kind: scratch, cache, cargo-target
       (run-out and study-driver-dir hold results that cost credits, so they need --kind). A directory is deleted only when its marker is not protect: true, it is older than --older-than
       (default 7d, at least 1h with --apply), it is not covered by the protect file (default ~/.konductor/bench-gc-protect.txt, one path or glob per line, # comments), it is not a git worktree
       or inside or holding one, holds no .git, is not the working directory, an open file or a command-line path of a running process, is not pointed at by a symlink, belongs to you,
       and the study pid in its marker is gone. Every condition is checked again just before each deletion. Deletions are appended to <root>/.bench-gc.log.
       --keep-last N spares the newest N directories of each kind. --adopt writes a marker into an older directory you name, so it can be reclaimed later (a dry run unless --apply);
       nothing is ever adopted on its own. --protect add appends a path or glob to the protect file; --protect list prints it)`;
