# Hand edits of bench/packs/konductor/complex tasks

Edits made by anyone other than a task's author, for the recheck bundle (a non-Claude family reads the lines that name a task).

## cx-carddemo-batchday

Author of the reference port and hidden tests: Claude-family workers (task `authorship`).

2026-12-07, mate (Claude), DEBT D-326: the reference solution (`solutions/cx-carddemo-batchday`) now follows two INTERFACE.md
rules it broke. A usage error prints one stderr line starting `error:` and exits 2 (`carddemo_port/cli.py`, a parser
subclass); an output directory whose parent is missing exits 2 and writes nothing (`carddemo_port/jobs.py` `_publish`).
Three tests in `solutions/cx-carddemo-batchday/tests/test_jobs.py` cover both. The task file, fixture and hidden tests are
unchanged, so the task's content hash and version stay as they were. The spec probe set lost its `referenceGaps` (U1 to U5,
O2) and is unsigned until the owner signs it again.

Left for the owner's paid list: the non-Claude recheck of the hidden tests (DEBT D-276), unchanged by this edit.
