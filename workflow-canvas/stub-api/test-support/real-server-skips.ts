// SPDX-License-Identifier: Apache-2.0
/**
 * The tests of the stub's HTTP suite that cannot run against the real server
 * (`WC_SERVER_BIN`), each with the reason. Without that variable nothing here
 * is read, and every test runs on the stub.
 */

interface Task {
  name: string;
  suite?: Task;
}

interface Skip {
  /** Matches the names of the suites and the test, joined by ` > `. */
  test: RegExp;
  why: string;
}

const CLOCK =
  'reads the stub clock to see a run in the middle, which the fake harness finishes in a moment';
const IDS =
  'expects the run id that the stub counts, and the real server makes its own';
const HARNESS =
  'expects the stub to serve the harness kiro-cli, and the real server serves the one it was started with';

const STUB_TIMES =
  'expects the start times of the stub clock, and the real server stamps its own';

const CONSOLE_KEEP =
  'pins the 60 second keep time of console lines, which the Rust tests pin with a clock they move';

const PROMPT_CAP =
  'the real server refuses a rendered prompt over 100 KiB, which the stub does not cap, and a param of 65536 four-byte characters makes one';
const STEERS_LIBRARY =
  'the test gives the stub a library table of its own, which a binary cannot take';

const TYPED_INPUT =
  'the fake harness opens no stage for typed input, and only the stub takes one for a recipe that turns typing on';

const GATES_NOT_SERVED =
  'the real server serves gates and the answer route in step 5j of the slice 5 plan, and that step removes this skip';

const SKIPS: Skip[] = [
  {
    test: /POST \/api\/runs\/\{id}\/stages\/\{stage}\/input for (a stage whose recipe turns typing on|a resumed run) > /,
    why: TYPED_INPUT,
  },
  {
    test: /POST \/api\/run while a person answers in the terminal of flow view > /,
    why: 'the question is put to a person at the terminal of the real server, which a test of this suite is not, so the real server answers trust_required here',
  },
  {
    test: /paths and methods > answers an unknown path with 404/,
    why: 'the real server serves the page at /, as the contract allows, and the test asserts / in the same case as the unknown paths',
  },
  {
    test: /POST \/api\/run > accepts the run (at once|without a name) and returns its id/,
    why: IDS,
  },
  {
    test: /POST \/api\/run > refuses a second run while one is active, with the id of the first/,
    why: CLOCK,
  },
  {
    test: /GET \/api\/runs\/\{id} > shows the first stage running when the run starts/,
    why: CLOCK,
  },
  {
    test: /GET \/api\/runs\/\{id} > goes through stage 1, stage 2 and the end as the clock moves/,
    why: CLOCK,
  },
  {
    test: /a run that ends with a blocked stage > (halts at the blocked stage with its reason, and leaves the next pending|lets a new run start once it has halted)/,
    why: CLOCK,
  },
  {
    test: /POST \/api\/session > trades the launch code for a token and says what it serves/,
    why: HARNESS,
  },
  {
    test: /POST \/api\/session > refuses the launch code once 60 seconds have passed/,
    why: 'moves the stub clock past the launch window',
  },
  {
    test: /POST \/api\/session > leaves out the operations it was started without/,
    why: 'starts the stub without operations it serves, which the real server cannot be told to do',
  },
  {
    test: /the wire types of the page read POST \/api\/session > with the reply of the stub/,
    why: HARNESS,
  },
  {
    test: /POST \/api\/validate > answers the laterSlice request of the contract with its example/,
    why: 'compares the prose of the message, which names the key by its path in the real server',
  },
  {
    test: /PUT \/api\/workflow > refuses a stage with parallel, and names the slice that adds it/,
    why: 'compares the prose of the message, which names the key by its path in the real server',
  },
  {
    test: /^GET \/api\/runs > lists the runs it played, newest first, each with its goal$/,
    why: STUB_TIMES,
  },
  {
    test: /^GET \/api\/runs > lists the active run as running$/,
    why: CLOCK,
  },
  {
    test: /^GET \/api\/runs\/\{id}\/events > (gives a follower the last lines of a run that just finished|answers at once for a run that finished over a minute ago, with no console line)$/,
    why: CONSOLE_KEEP,
  },
  {
    test: /^POST \/api\/run of a workflow that declares data > takes a declared param of 65536 code points$/,
    why: PROMPT_CAP,
  },
  {
    test: /^the checks of a run over HTTP > defers every declared check while the first stage runs/,
    why: CLOCK,
  },
  {
    test: /^GET \/api\/library (at its response limits|over its entry limit|with )/,
    why: STEERS_LIBRARY,
  },
  {
    test: /^the library with a valid ready source over the text byte limit > (?!is over the limit by its own count)/,
    why: STEERS_LIBRARY,
  },
  {
    test: /^POST \/api\/library\/\{name}\/copy > moves nothing while the root has an active run/,
    why: CLOCK,
  },
  {
    test: /^POST \/api\/workflows on a server with no agent installed > reports the empty catalog/,
    why: 'the real server lists its fixed set of specialists, and has no way to start with an empty catalog',
  },
  {
    test: /^POST \/api\/workflows when the workspace is busy > creates nothing while a run is active, then creates after it/,
    why: CLOCK,
  },
  {
    test: /^a run blocked for STOPPED > /,
    why: 'a script of the fake harness has no way to ask for a stop, which a marker in the run folder does, and the Rust tests make one',
  },
  {
    test: /^(a gate that waits|the answer route|a human_input gate|a rejected review in a loop|a gate in a run that another program started) > /,
    why: GATES_NOT_SERVED,
  },
  {
    test: /^a run blocked for (REJECTED|NEEDS_PERSON) > /,
    why: 'a fake reply ends one pass of an agent stage, and these reasons come from a gate, which the real server serves in step 5j of the slice 5 plan, and that step removes this skip',
  },
  {
    test: /^GET \/api\/workflow( when the root has no file| with the file of the contract example)? > (returns the sample workflow, its hash and its view|returns null text, hash and view|returns exactly what the example shows)$/,
    why: 'compares the stage_fields of both gate kinds, which the real server serves in step 5j of the slice 5 plan, and that step removes this skip',
  },
  {
    test: /^a run blocked for LOOP_EXHAUSTED > /,
    why: 'a fake reply ends one pass of a stage, and LOOP_EXHAUSTED needs a loop, which loops.test.ts runs against the real server',
  },
];

function fullName(task: Task): string {
  return task.suite?.name
    ? `${fullName(task.suite)} > ${task.name}`
    : task.name;
}

/** The reason to skip this test against the real server, or undefined. */
export function skipAgainstRealServer(task: Task): string | undefined {
  const name = fullName(task);
  return SKIPS.find((skip) => skip.test.test(name))?.why;
}
