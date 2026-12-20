// SPDX-License-Identifier: Apache-2.0
'use strict';

// OS isolation for the agent and its check commands.
//
// With `unshare --user --map-root-user --mount --pid --fork --kill-child --mount-proc`
// the command runs in its own mount and pid namespace. The real home, /tmp, /var/tmp
// and /dev/shm are remounted read-only, the run's scratch root is writable again,
// credential paths are hidden, container-runtime sockets and other user-writable trees
// are masked, and the capability sets are emptied before the agent starts, so it
// cannot remount anything. --kill-child ends every process in the namespace (including
// setsid grandchildren) when the first one exits. The unshare parent ignores SIGTERM and SIGINT while it waits,
// and every process in the namespace inherits that, so a timeout must send SANDBOX_KILL_SIGNAL (SIGKILL): a
// SIGTERM is ignored and a spawnSync waits forever (D-314). The network is not isolated, except with
// `offline`, which adds a network namespace (loopback only) for check commands that must run without one.
//
// On macOS, where there is no unshare, `sandbox-exec` applies a generated profile with the same
// layout: writes to the real home, /tmp and the user temp dir are denied (except ~/Library, where
// system frameworks keep caches and keychains, but not ~/Library/LaunchAgents), the scratch root stays writable, the same
// credential paths and masks are denied for reading and for Unix-socket connects, as are launchd's
// per-session sockets (the ssh-agent) and the user's keychains, and GUI launchers, launchctl and the
// keychain CLIs cannot run.
// `offline` denies outbound connections except to localhost.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SANDBOX_KILL_SIGNAL = 'SIGKILL';
const UNSHARE_FLAGS = ['--user', '--map-root-user', '--mount', '--pid', '--fork', '--kill-child', '--mount-proc'];
// Names relative to the real home; directories get an empty tmpfs, files /dev/null.
// --hide and BENCH_HIDE_EXTRA add more (for example site-specific cookie or token paths).
const HIDE_IN_HOME = [
  '.aws', '.ssh', '.gnupg', '.kiro', '.konductor', '.claude', '.claude.json', '.config', '.docker',
  '.git-credentials', '.netrc', '.npmrc', '.pypirc',
  '.bash_history', '.zsh_history', '.zhistory', '.sh_history', '.python_history', '.node_repl_history',
  '.psql_history', '.mysql_history', '.lesshst', '.viminfo',
];
// Credential-bearing paths an agent has no use for, hidden on top of HIDE_IN_HOME unless BENCH_NO_DEFAULT_HIDE=1 or
// `defaultHide: false`. Credential files inside a directory the build needs (.cargo) are masked one by one; .cargo/bin,
// .rustup, .cache and the language toolchains stay readable. The credential-tool names are joined so no internal tool name sits in this file.
const joinParts = (...p) => p.join('');
const HIDE_CREDENTIALS_IN_HOME = [
  joinParts('.mid', 'way'), joinParts('.mw', 'init'), joinParts('.a', 'da'), '.gitconfig', '.cargo/credentials.toml', '.cargo/credentials',
  '.kube', '.azure', '.oci', '.vault-token', '.pgpass', '.my.cnf', '.s3cfg', '.boto', '.password-store', '.gem/credentials',
  '.terraform.d/credentials.tfrc.json', '.local/share/keyrings',
];
const defaultHideOn = () => process.env.BENCH_NO_DEFAULT_HIDE !== '1';
// What a mode hides under the home, for the run record: nothing for mode none.
function describeHide(mode, hide = [], { defaultHide = defaultHideOn() } = {}) {
  const hideInHome = mode === 'none' ? [] : [...HIDE_IN_HOME, ...(defaultHide ? HIDE_CREDENTIALS_IN_HOME : [])];
  return { defaultHide, hide: [...hide], hideInHome };
}
// kiro-cli keeps its auth database under ~/.local/share on Linux and ~/Library/Application Support on macOS.
const MASK_IN_HOME = ['.local/share/kiro-cli', 'Library/Application Support/kiro-cli']
  .flatMap((d) => ['data.sqlite3', 'data.sqlite3-wal', 'data.sqlite3-shm'].map((f) => `${d}/${f}`));
const SANDBOX_BIN = 'sandbox-exec';
const sandboxWritableInHome = (homes) => homes.map((h) => path.join(h, 'Library'));
// ~/Library dirs whose contents macOS loads and runs outside the sandbox. sandbox-exec leaves the rest of
// ~/Library writable for system frameworks but denies writes here, and a tripwire hit here is flagged.
const LIBRARY_AUTORUN = [
  'Library/LaunchAgents', 'Library/Services', 'Library/Scripts', 'Library/PreferencePanes', 'Library/Input Methods',
  'Library/QuickLook', 'Library/Spotlight', 'Library/Screen Savers', 'Library/Internet Plug-Ins',
];
const sandboxFlaggedInHome = (homes) => homes.flatMap((h) => LIBRARY_AUTORUN.map((d) => path.join(h, d)));
// The login keychain stays unlocked for the session; the profile denies reading it and running the
// keychain CLIs, since items whose ACL trusts them return secrets without a prompt.
const KEYCHAINS_IN_HOME = ['Library/Keychains'];
const KEYCHAIN_CLIENTS = ['/usr/bin/security'];
const KEYCHAIN_CLIENT_RE = '/git-credential-osxkeychain$';
const GUI_LAUNCHERS = ['/usr/bin/open', '/usr/bin/osascript', '/usr/bin/xdg-open', '/usr/local/bin/xdg-open', '/opt/homebrew/bin/xdg-open'];
// Jobs launchd starts do not inherit the sandbox.
const LAUNCHD_CLIENTS = ['/bin/launchctl'];
// launchd's per-session sockets (SSH_AUTH_SOCK points at one of these).
const LAUNCHD_SOCKET_RE = '^(/System/Volumes/Data)?/private/var/run/com\\.apple\\.launchd\\.[^/]+(/|$)';
// macOS also reaches every path under /Users through the data volume.
const DATA_VOLUME = '/System/Volumes/Data';
const RO_SYSTEM_DIRS = ['/tmp', '/var/tmp', '/dev/shm'];
const SOCKET_DIRS = ['/run', '/var/run'];
// POSIX message queues are shared by every process in the host's IPC namespace, which the sandbox does not unshare.
const IPC_DIRS = ['/dev/mqueue'];
const SOCKET_RE = /docker|containerd|podman|crio|buildkit/i;
const TREE_BASES = ['/', '/var', '/opt', '/srv', '/mnt', '/media'];
const SYSTEM_TOPS = new Set(['bin', 'boot', 'dev', 'etc', 'home', 'lib', 'lib32', 'lib64', 'lost+found', 'proc', 'root', 'run', 'sbin', 'snap', 'sys', 'tmp', 'usr', 'var', 'opt', 'srv', 'mnt', 'media']);

const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const uniq = (xs) => [...new Set(xs)];

function realDirs(paths) {
  const out = new Set();
  for (const p of paths) {
    try {
      if (fs.statSync(p).isDirectory()) out.add(fs.realpathSync(p));
    } catch { /* absent */ }
  }
  return [...out];
}

function realHomes(home = os.homedir()) {
  const user = os.userInfo().username;
  return realDirs([home, os.userInfo().homedir, `/home/${user}`]);
}

/**
 * The real os.tmpdir(), or /tmp when TMPDIR is inside a real HOME (such as an agent session's scratch dir).
 * For internal temp dirs that a home guard (cap variant scratch, the plant runner-private dir) would refuse.
 * `homes` are real paths; the default is realHomes().
 */
function tmpOutsideHome(homes = realHomes()) {
  const tmp = realOrNull(os.tmpdir()) || path.resolve(os.tmpdir());
  return homes.some((h) => inside(tmp, h)) ? '/tmp' : tmp;
}

const statOrNull = (p) => { try { return fs.statSync(p); } catch { return null; } };
const realOrNull = (p) => { try { return fs.realpathSync(p); } catch { return null; } };
const inside = (child, parent) => child === parent || child.startsWith(parent + path.sep);

function listDirs(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(dir, e.name));
  } catch { return []; }
}

function writable(p) {
  try { fs.accessSync(p, fs.constants.W_OK); return true; } catch { return false; }
}

// Directories the current user can write outside the home and /tmp (for example a shared
// work tree or an audit spool), found one or two levels below the usual roots.
function writableTrees() {
  const out = new Set();
  for (const base of TREE_BASES) {
    for (const d of listDirs(base)) {
      if (base === '/' && SYSTEM_TOPS.has(path.basename(d))) continue;
      if (writable(d)) out.add(d);
      else if (base === '/') for (const c of listDirs(d)) if (writable(c)) out.add(c);
    }
  }
  return [...out];
}

// writableTrees skips /usr, but Intel Homebrew leaves /usr/local user-writable, and a binary planted
// there shadows a system command outside the run. sandbox-exec makes these read-only.
function userLocalTrees(base = '/usr/local') {
  return [base, ...listDirs(base)].filter(writable);
}

// Container runtime sockets (docker.sock and friends) are root-equivalent and ignore read-only mounts.
function runtimeSockets(dirs = SOCKET_DIRS) {
  const out = [];
  for (const d of dirs) {
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) if (e.isSocket() && SOCKET_RE.test(e.name)) out.push(path.join(d, e.name));
  }
  return uniq(out.map((p) => realOrNull(p) || p));
}

function sshAgentDirs(tmp = os.tmpdir()) {
  return listDirs(tmp).filter((d) => path.basename(d).startsWith('ssh-'));
}

function runtimeDir() {
  const dir = `/run/user/${os.userInfo().uid}`;
  return statOrNull(dir)?.isDirectory() ? dir : null;
}

function findAnswerKeys(root, name = '.bench-answer-key.md', depth = 6) {
  const out = [];
  const walk = (dir, d) => {
    let ents = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(dir, e.name);
      if (e.isFile() && e.name === name) out.push(p);
      else if (e.isDirectory() && d > 0 && e.name !== 'node_modules' && e.name !== '.git') walk(p, d - 1);
    }
  };
  walk(root, depth);
  return out;
}

// Directory: empty tmpfs. File or socket: /dev/null. Absent paths are skipped.
function maskLine(p) {
  const st = statOrNull(p);
  if (!st) return null;
  return st.isDirectory() ? `mount -t tmpfs tmpfs ${shq(p)}` : `mount --bind /dev/null ${shq(p)}`;
}

// The `ip` binary lives in /usr/sbin, which is not always on a user's PATH.
function findIp() {
  for (const dir of [...(process.env.PATH || '').split(path.delimiter), '/usr/sbin', '/sbin', '/usr/bin']) {
    const p = path.join(dir, 'ip');
    try { fs.accessSync(p, fs.constants.X_OK); return p; } catch { /* next */ }
  }
  return null;
}

function hideTargets(homes, hide, masks) {
  const targets = [];
  for (const h of homes) {
    for (const d of [...HIDE_IN_HOME, ...hide]) targets.push(path.isAbsolute(d) ? d : path.join(h, d));
    for (const f of MASK_IN_HOME) targets.push(path.join(h, f));
  }
  return withoutNested(uniq([...targets, ...masks]));
}

// The real path of a target, or its absolute path when it does not exist yet. The kernel mounts on the real path, so a
// hide named through a symlinked parent (/home/u -> /local/home/u) must be compared and mounted as the real one.
function resolveTarget(t) {
  const abs = path.resolve(t);
  try { return fs.realpathSync(abs); } catch { return abs; }
}

// A target inside another one is already hidden with it, and mounting over a path the parent tmpfs removed aborts
// the setup script. Needed when --hide names a tree (the checkout) that also holds bench fixtures and tasks.
// Returns the resolved paths, which are also what the mount script and the macOS profile are given.
function withoutNested(targets) {
  const abs = uniq(targets.map(resolveTarget));
  return abs.filter((p) => !abs.some((q) => p !== q && inside(p, q)));
}

// The hide mounts go on after the scratch bind, and the macOS read denies come after the scratch allow, so a root under
// a hidden path (TMPDIR in a session scratch dir under ~/.kiro) would vanish inside the run (D-101). `roots` is
// [[kind, realPath]]; `targets` are hideTargets() paths, already resolved.
function refuseHiddenRoots(roots, targets) {
  for (const [kind, dir] of roots) {
    const t = targets.find((h) => inside(dir, h));
    if (t) throw new Error(`bench: the ${kind} ${dir} is under ${t}, which the isolation hides; set TMPDIR outside it (for example TMPDIR=/tmp)`);
  }
}

const sbq = (s) => `"${String(s).replace(/[\\"]/g, '\\$&')}"`;
const withDataVolume = (p) => (p.startsWith('/Users/') ? [p, DATA_VOLUME + p] : [p]);
const subpaths = (ps) => uniq(ps.flatMap(withDataVolume)).map((p) => `  (subpath ${sbq(p)})`);
const reEscape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The last matching rule wins, so each allow follows the deny it carves out of, and the read denies come last.
function buildProfile({ scratchRoot, writable = [], homes, systemDirs, hide, masks, readOnlyTrees, frozenDirs = [], offline = false }) {
  const block = (head, ps) => (ps.length ? [`(${head}`, ...subpaths(ps), ')'] : []);
  const hidden = [...hideTargets(homes, hide, masks), ...homes.flatMap((h) => KEYCHAINS_IN_HOME.map((d) => path.join(h, d)))];
  // A Time Machine local snapshot exposes another copy of the home under /private/var/folders.
  const names = uniq([...HIDE_IN_HOME, ...hide].filter((d) => !path.isAbsolute(d))).map(reEscape).join('|');
  const snapshotRe = homes.map((h) => `  (regex #"^(${reEscape(DATA_VOLUME)})?/private/var/folders/.*/persist-com\\.apple\\.TimeMachine[^/]*${reEscape(h)}/(${names})(/|$)")`);
  const launchdSockets = `  (regex #"${LAUNCHD_SOCKET_RE}")`;
  return [
    '(version 1)',
    '(allow default)',
    ...block('deny file-write*', [...homes, ...systemDirs, ...readOnlyTrees]),
    ...block('allow file-write*', sandboxWritableInHome(homes)),
    // Anything written here would run outside the sandbox later (a login item, a service, a plug-in).
    ...block('deny file-write*', homes.flatMap((h) => LIBRARY_AUTORUN.map((d) => path.join(h, d)))),
    ...block('allow file-write*', [scratchRoot, ...writable]),
    // After the scratch allow, so it holds even when the directory sits under a path that rule covers. The child
    // keeps writing through the descriptors it inherited; it cannot open, truncate, replace or remove the files.
    ...block('deny file-write*', frozenDirs),
    ...block('deny file-read* file-write*', hidden),
    ...(homes.length ? ['(deny file-read* file-write*', ...snapshotRe, ')'] : []),
    '(deny file-read* file-write*', launchdSockets, ')',
    // A Unix-socket connect() is checked as network-outbound, not as a file read.
    // Filters inside one (remote unix-socket ...) are ANDed, so each path gets its own.
    '(deny network-outbound', ...[...subpaths(hidden), launchdSockets].map((f) => `  (remote unix-socket ${f.trim()})`), ')',
    '(deny process-exec', ...[...GUI_LAUNCHERS, ...LAUNCHD_CLIENTS, ...KEYCHAIN_CLIENTS].map((p) => `  (literal ${sbq(p)})`),
    `  (regex #"${KEYCHAIN_CLIENT_RE}")`, ')',
    ...(offline ? ['(deny network-outbound (remote ip "*:*"))', '(allow network-outbound (remote ip "localhost:*"))'] : []),
  ].join('\n');
}

// A soft mask is best effort: its path can vanish or refuse the mount after the listing (an ssh-agent dir
// is removed when its session ends), and that must not abort the whole script under `set -e`.
function softMaskLine(p) {
  if (!statOrNull(p)) return null;
  const mount = statOrNull(p).isDirectory() ? `mount -t tmpfs tmpfs ${shq(p)}` : `mount --bind /dev/null ${shq(p)}`;
  return `if [ -e ${shq(p)} ]; then ${mount} || echo ${shq(`bench: could not hide ${p}`)} >&2; fi`;
}

// Empties `parent` (a tmpfs) and puts `child`, a directory inside it, back read-only. The child is held open on fd 9
// first, because the tmpfs hides its path; -c stops `mount` resolving /proc/<pid>/fd/9 back to that hidden path.
// The parent itself then goes read-only, so the agent cannot make files or sockets beside the child.
function exposeOnlyLines({ parent, child }) {
  return [
    `exec 9< ${shq(child)}`,
    `mount -t tmpfs tmpfs ${shq(parent)}`,
    `mkdir ${shq(child)}`,
    `mount -c --bind /proc/$$/fd/9 ${shq(child)} && mount -o remount,ro,bind ${shq(child)}`,
    `mount -o remount,ro,bind ${shq(parent)}`,
    'exec 9<&-',
  ];
}

function buildScript({ scratchRoot, writable = [], homes, systemDirs, hide, masks, readOnlyTrees, readOnly = [], exposeOnly = [], softMasks = [], offline = false }) {
  const lines = ['set -e', 'ro() { mount --rbind "$1" "$1" && mount -o remount,ro,bind "$1"; }'];
  for (const d of [...homes, ...systemDirs, ...readOnlyTrees]) lines.push(`ro ${shq(d)}`);
  for (const d of [scratchRoot, ...writable]) lines.push(`mount --bind ${shq(d)} ${shq(d)} && mount -o remount,rw,bind ${shq(d)}`);
  // After the scratch rw bind, so a directory inside scratch (the plant dir) ends up read-only.
  for (const d of readOnly) lines.push(`ro ${shq(d)}`);
  for (const e of exposeOnly) lines.push(...exposeOnlyLines(e));
  const soft = softMasks.map(resolveTarget);
  for (const t of hideTargets(homes, hide, masks)) {
    const line = soft.includes(t) ? softMaskLine(t) : maskLine(t);
    if (line) lines.push(line);
  }
  // Loopback must come up while the namespace still holds its capabilities; a missing `ip` leaves it down.
  if (offline) lines.push(`${shq(findIp() || 'ip')} link set lo up >/dev/null 2>&1 || true`);
  // Empty capability sets: the agent cannot undo any mount above. Fails closed when setpriv is missing.
  lines.push('exec setpriv --no-new-privs --bounding-set -all --inh-caps -all -- "$@"');
  return lines.join('\n');
}

/**
 * Returns {mode, wrap(file, args)}. Mode 'none' passes commands through unchanged.
 * `scratchRoot` is the only path under /tmp (or anywhere) that stays writable.
 * `hide` lists extra home-relative (or absolute) paths to hide; the credential set above is added unless `defaultHide` is false.
 * `mask` lists extra paths to hide (bench fixtures, reference solutions, the output
 * directory); every answer key under `mask` or `keyRoots` is blanked as well. `keep` lists
 * paths that must stay visible (the agent binary). `frozenDirs` lists directories the command can read but not change
 * (sandbox-exec only; the live stdout and stderr files, see liveStdioDir). `offline` also gives the command an empty network namespace.
 * `readOnly` lists directories (the plant dir) that stay readable but cannot be changed, even inside scratch. `exposeOnly` is
 * `[{parent, child}]`: `parent` is emptied and only `child`, inside it, shows again, read-only (a run's socket root among
 * its siblings). Both are namespace mode only, which is the only mode plant runs are comparable in. `writable` lists
 * directories outside the scratch root that stay writable as well (the kiro-cli introspect dumps, a sibling of the run root).
 */
function makeIsolation({ mode, scratchRoot, writable: writableDirs = [], home, hide: extraHide = [], mask = [], keyRoots = [], keep = [], frozenDirs = [], readOnly = [], exposeOnly = [], socketDirs, sshTmp, offline = false, defaultHide = defaultHideOn() }) {
  // `container` is built per trial by `bench run` (agent-container.js); anything else asking for it would run uncontained.
  if (mode === 'container') throw new Error('--isolate container is for bench run only; use unshare, sandbox-exec or auto here');
  if (mode !== 'unshare' && mode !== SANDBOX_BIN) return { mode: 'none', wrap: (file, args) => ({ file, args }) };
  const hide = defaultHide ? uniq([...HIDE_CREDENTIALS_IN_HOME, ...extraHide]) : extraHide;
  const scratch = fs.realpathSync(scratchRoot);
  const extraWritable = uniq(writableDirs.map((d) => fs.realpathSync(d))).filter((d) => !inside(d, scratch));
  const homes = realHomes(home);
  refuseHiddenRoots([['scratch root', scratch], ...extraWritable.map((d) => ['writable dir', d])], hideTargets(homes, hide, []));
  const systemDirs = realDirs([...RO_SYSTEM_DIRS, os.tmpdir()]);
  const pathDirs = (process.env.PATH || '').split(path.delimiter).map(realOrNull).filter(Boolean);
  const keepPaths = [...pathDirs, process.execPath, ...keep.map((k) => realOrNull(k)).filter(Boolean)];

  // A user-writable tree is hidden unless it holds the scratch root, a home or a tool the agent needs;
  // a tree holding a tool is made read-only instead.
  const hidden = [];
  const readOnlyTrees = [];
  for (const t of writableTrees()) {
    const r = realOrNull(t);
    if (!r || systemDirs.includes(r) || inside(scratch, r) || extraWritable.some((w) => inside(w, r)) || homes.some((h) => inside(h, r) || inside(r, h))) continue;
    (keepPaths.some((k) => inside(k, r)) ? readOnlyTrees : hidden).push(r);
  }

  const sshDirs = sshAgentDirs(sshTmp);
  const tmpMasks = [...runtimeSockets(socketDirs), ...sshDirs, runtimeDir(), ...realDirs(IPC_DIRS), ...hidden].filter(Boolean);
  const dirMasks = mask.map((m) => realOrNull(m)).filter((m) => m && !inside(scratch, m) && !inside(m, scratch));
  const keys = uniq([...mask, ...keyRoots].flatMap((m) => findAnswerKeys(m))).filter((k) => !dirMasks.some((d) => inside(k, d)));
  const masks = uniq([...tmpMasks, ...dirMasks, ...keys]).filter((m) => !inside(scratch, m));
  if (mode === SANDBOX_BIN) {
    const sbReadOnly = uniq([...readOnlyTrees, ...userLocalTrees().map(realOrNull).filter(Boolean)]);
    const frozen = frozenDirs.map((d) => realOrNull(d)).filter(Boolean);
    const profile = buildProfile({ scratchRoot: scratch, writable: extraWritable, homes, systemDirs, hide, masks, readOnlyTrees: sbReadOnly, frozenDirs: frozen, offline });
    return { mode, profile, flaggedInHome: sandboxFlaggedInHome(homes), wrap: (file, args) => ({ file: SANDBOX_BIN, args: ['-p', profile, file, ...args] }) };
  }
  const realChild = ({ parent, child }) => {
    const [p, c] = [fs.realpathSync(parent), fs.realpathSync(child)];
    if (!inside(c, p) || c === p) throw new Error(`exposeOnly: ${child} is not inside ${parent}`);
    return { parent: p, child: c };
  };
  const script = buildScript({ scratchRoot: scratch, writable: extraWritable, homes, systemDirs, hide, masks, readOnlyTrees, readOnly: readOnly.map((d) => fs.realpathSync(d)), exposeOnly: exposeOnly.map(realChild), softMasks: sshDirs, offline });
  return {
    mode,
    script,
    masked: hideTargets(homes, hide, masks).filter((t) => statOrNull(t)),
    wrap: (file, args) => ({ file: 'unshare', args: [...UNSHARE_FLAGS, ...(offline ? ['--net'] : []), 'sh', '-c', script, 'sh', file, ...args] }),
  };
}

// Proves the namespace works here: scratch is writable, the real home and /tmp are not, and
// no capabilities remain (checked with access(2), so a broken namespace never writes to the real home).
function probeUnshare(home = os.homedir()) {
  const scratch = fs.mkdtempSync(path.join(tmpOutsideHome(realHomes(home)), 'w-'));
  try {
    const iso = makeIsolation({ mode: 'unshare', scratchRoot: scratch, home });
    const homeDir = realHomes(home)[0];
    const test = [
      `touch ${shq(path.join(scratch, 'ok'))} || exit 2`,
      `if [ -w ${shq(homeDir)} ]; then exit 3; fi`,
      `if [ -w ${shq(fs.realpathSync(os.tmpdir()))} ]; then exit 4; fi`,
      `grep -q '^CapEff:[[:space:]]*0000000000000000$' /proc/self/status || exit 5`,
      'exit 0',
    ].join('; ');
    const w = iso.wrap('sh', ['-c', test]);
    const r = spawnSync(w.file, w.args, { encoding: 'utf8', timeout: 20000, killSignal: SANDBOX_KILL_SIGNAL });
    const reasons = { 2: 'scratch dir not writable', 3: 'real home still writable', 4: 'tmp still writable', 5: 'capabilities not dropped' };
    if (r.status === 0) return { ok: true, reason: null };
    const why = r.error ? r.error.message : (reasons[r.status] || (r.stderr || '').trim().split('\n').pop() || `exit ${r.status}`);
    return { ok: false, reason: why };
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

// Same proof under the sandbox profile, plus a read of a masked file it plants, so a profile whose
// read denies did not apply fails too. access(2) honours the profile, so nothing is written outside scratch.
// `makeIso` replaces makeIsolation (for tests).
function probeSandboxExec(home = os.homedir(), makeIso = makeIsolation) {
  const scratch = fs.mkdtempSync(path.join(tmpOutsideHome(realHomes(home)), 'w-'));
  const masked = fs.mkdtempSync(path.join(os.tmpdir(), 'w-mask-'));
  try {
    const secret = path.join(fs.realpathSync(masked), 'secret');
    fs.writeFileSync(secret, 'x');
    const iso = makeIso({ mode: SANDBOX_BIN, scratchRoot: scratch, home, mask: [masked] });
    const homeDir = realHomes(home)[0];
    const test = [
      `touch ${shq(path.join(fs.realpathSync(scratch), 'ok'))} || exit 2`,
      `if [ -w ${shq(homeDir)} ]; then exit 3; fi`,
      `if [ -w ${shq(fs.realpathSync(os.tmpdir()))} ]; then exit 4; fi`,
      `if cat ${shq(secret)} >/dev/null 2>&1; then exit 5; fi`,
      'exit 0',
    ].join('; ');
    const w = iso.wrap('/bin/sh', ['-c', test]);
    const r = spawnSync(w.file, w.args, { encoding: 'utf8', timeout: 20000, killSignal: SANDBOX_KILL_SIGNAL });
    const reasons = { 2: 'scratch dir not writable', 3: 'real home still writable', 4: 'tmp still writable', 5: 'masked path still readable' };
    if (r.status === 0) return { ok: true, reason: null };
    const why = r.error ? r.error.message : (reasons[r.status] || (r.stderr || '').trim().split('\n').pop() || `exit ${r.status}`);
    return { ok: false, reason: why };
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
    fs.rmSync(masked, { recursive: true, force: true });
  }
}

// `container` (agent-container.js) runs each trial's agent in its own container; it is never picked by `auto`.
const ISOLATE_MODES = ['auto', 'unshare', SANDBOX_BIN, 'container', 'none'];
// Only an OS-enforced mode makes runs comparable. 'none', 'auto' (not a resolved mode) and anything unrecorded do not.
const COMPARABLE_MODES = ['unshare', SANDBOX_BIN, 'container'];
const isComparableMode = (mode) => COMPARABLE_MODES.includes(mode);

/** Whether a stored result may be counted in a verdict. A recorded `comparable` can only tighten what the mode says. */
function resultComparable(r) {
  if (!r || !isComparableMode(r.isolation)) return false;
  return r.comparable !== false;
}
const PROBES = { unshare: probeUnshare, [SANDBOX_BIN]: probeSandboxExec, container: (home) => require('./agent-container.js').probeContainer(home) };
const LABELS = { unshare: 'mount namespace', [SANDBOX_BIN]: 'sandbox-exec', container: 'per-trial container' };
const autoMode = (platform = process.platform) => (platform === 'darwin' ? SANDBOX_BIN : 'unshare');

/**
 * Resolves --isolate. `auto` uses sandbox-exec on macOS and the namespace elsewhere, and aborts when
 * the probe fails: an unattended trust-all-tools agent must not silently run uncontained.
 * `none` is the explicit opt-out. `probeFn` replaces the probe of the chosen mode (for tests).
 */
function resolveIsolation(requested, home, probeFn) {
  if (requested === 'none') return { mode: 'none', reason: 'requested' };
  if (!ISOLATE_MODES.includes(requested)) throw new Error(`--isolate must be one of ${ISOLATE_MODES.join(', ')}`);
  const mode = requested === 'auto' ? autoMode() : requested;
  const probe = (probeFn || PROBES[mode])(home);
  if (probe.ok) return { mode, reason: requested === 'auto' ? 'auto: probe passed' : 'requested' };
  if (requested !== 'auto') throw new Error(`--isolate ${mode} is not usable here: ${probe.reason}`);
  throw new Error(`${LABELS[mode]} isolation is unavailable (${probe.reason}). Fix that, or pass --isolate none to run without containment.`);
}

// The mode `auto` would pick, or null when its probe fails here (recheck then runs uncontained, as before).
function workingMode(home) {
  const mode = autoMode();
  return PROBES[mode](home).ok ? mode : null;
}

// Where a run's live stdout and stderr files are written, or null when they go straight to the out dir.
// Only sandbox-exec needs a directory: it denies even fstat on a descriptor whose file is under a masked path, and
// the out dir is masked. The directory is a sibling of the run's scratch root, so it is outside the space the agent
// can write, and the profile freezes it (frozenDirs). Linux hands the child descriptors opened on the out dir files.
function liveStdioDir(mode, runRoot) {
  if (mode !== SANDBOX_BIN) return null;
  return path.join(path.dirname(runRoot), `${path.basename(runRoot)}-stdio`);
}

module.exports = {
  liveStdioDir, makeIsolation, probeUnshare, probeSandboxExec, resolveIsolation, workingMode, autoMode, realHomes, tmpOutsideHome, writableTrees, userLocalTrees, runtimeSockets, findAnswerKeys,
  UNSHARE_FLAGS, SANDBOX_KILL_SIGNAL, shq, HIDE_IN_HOME, HIDE_CREDENTIALS_IN_HOME, describeHide, ISOLATE_MODES, COMPARABLE_MODES, isComparableMode, resultComparable,
};
