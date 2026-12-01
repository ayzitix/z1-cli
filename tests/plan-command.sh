#!/usr/bin/env bash
# `/plan`: the console's read of the agent's task plan.
#
# The plan is a document the model owns, so the console only ever reads it. This
# drives `chat.ts` on a pty with a fixture workspace and asserts the three things
# a reader sees: the header, the first row (the current task, not the file's
# first row), and the prompt coming back afterwards — plus the two promises the
# command makes: an unknown reference is one line rather than the whole file,
# and the file is byte-identical after the session.
set -u -o pipefail

TSX="${Z1_SDK_REPO:-$HOME/Projects/z1-sdk}/node_modules/.bin/tsx"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CHAT="$(cd "$HERE/.." && pwd)/chat.ts"
PTY="$HERE/pty-run.py"

if [ ! -x "$TSX" ]; then
  echo "FAIL: tsx not found at $TSX (set Z1_SDK_REPO)" >&2
  exit 1
fi
if [ ! -f "$CHAT" ]; then
  echo "FAIL: chat.ts not found at $CHAT" >&2
  exit 1
fi
# The pty harness and the assertions are Python. POSIX machines have `python3`;
# a Windows checkout has `python` and a Store stub behind the other name, so the
# interpreter is discovered by running it rather than by trusting `command -v`.
PYTHON=""
for candidate in python3 python; do
  if command -v "$candidate" >/dev/null 2>&1 && "$candidate" -c '' >/dev/null 2>&1; then
    PYTHON="$candidate"
    break
  fi
done
# Windows Python writes its stdout in the console code page, which cannot
# encode `·`, `→` or `⬡`; the assertions print what the console printed.
export PYTHONIOENCODING=utf-8

if [ -z "$PYTHON" ]; then
  echo "FAIL: python3 is required for the pty checks" >&2
  exit 1
fi

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT INT TERM

repo="$tmp/repo"
mkdir -p "$repo/.z1"
git -C "$repo" init -q

# The same document the brief uses: five tasks, one in progress, one done, one
# blocked, and `prompt` unblocked. File order is deliberately not row order, so
# a renderer that forgot `displayOrder` fails the first row.
cat >"$repo/.z1/plan.json" <<'JSON'
{
  "schemaVersion": 1,
  "revision": 3,
  "goal": "Ship item 1: tasks and a plan the agent owns",
  "createdAt": "2026-02-03T09:12:44.118Z",
  "updatedAt": "2026-02-03T09:31:02.004Z",
  "tasks": [
    { "id": "read-meta-js", "title": "Read z1-tools/lib/meta.js", "status": "done", "dependsOn": [], "owner": "main", "note": null, "createdAt": "2026-02-03T09:12:44.118Z", "updatedAt": "2026-02-03T09:24:10.551Z" },
    { "id": "write-plan-tools", "title": "Add plan.read, plan.write and task.update", "status": "in_progress", "dependsOn": ["read-meta-js"], "owner": "main", "note": "z1-tools/lib/plan.js", "createdAt": "2026-02-03T09:12:44.118Z", "updatedAt": "2026-02-03T09:31:02.004Z" },
    { "id": "prompt", "title": "Add the core.plan section", "status": "pending", "dependsOn": [], "owner": "main", "note": null, "createdAt": "2026-02-03T09:12:44.118Z", "updatedAt": "2026-02-03T09:31:02.004Z" },
    { "id": "tests", "title": "Unit tests for the plan tools", "status": "pending", "dependsOn": ["write-plan-tools"], "owner": "main", "note": null, "createdAt": "2026-02-03T09:12:44.118Z", "updatedAt": "2026-02-03T09:31:02.004Z" },
    { "id": "live-run", "title": "One live model run through z1", "status": "blocked", "dependsOn": ["tests"], "owner": "main", "note": null, "createdAt": "2026-02-03T09:12:44.118Z", "updatedAt": "2026-02-03T09:31:02.004Z" }
  ]
}
JSON

plan_sha() { # dir
  "$PYTHON" - "$1/.z1/plan.json" <<'PY'
import hashlib, sys
print(hashlib.sha256(open(sys.argv[1], 'rb').read()).hexdigest())
PY
}

env_args=(
  "Z1_MODEL=mock/mock-1"
  "Z1_WEB_AUTOSTART=off"
  "Z1_MODULES_DIR=${Z1_MODULES_DIR:-$HOME/.local/share/z1/modules}"
)

run_pty() { # out input dir extra-env...
  local out="$1" input="$2" dir="$3"
  shift 3
  ( cd "$dir" && PTY_INPUT_FILE="$input" PTY_SIZE=40x120 PTY_SETTLE=2.0 PTY_GAP=0.5 \
      "$PYTHON" "$PTY" "$out" 40 \
      env "${env_args[@]}" \
      "Z1_DB=$tmp/run.db" "Z1_TOOLS_FILE=$tmp/tools.json" \
      "Z1_PINNED=off" "$@" "$TSX" "$CHAT" ) || {
    echo "FAIL: pty run ($out) did not exit" >&2
    exit 1
  }
}

strip() { # raw-file
  "$PYTHON" - "$1" <<'PY'
import re, sys
text = re.sub(rb'\x1b\[[0-9;?]*[A-Za-z]', b'', open(sys.argv[1], 'rb').read())
text = text.decode('utf-8', 'replace').replace('\r\n', '\n').replace('\r', '')
sys.stdout.write(text)
PY
}

before="$(plan_sha "$repo")"

# --- 1. bare `/plan`: header, rows current-task-first, then the prompt ---------
printf '/plan\n/exit\n' >"$tmp/plan.txt"
run_pty "$tmp/plan.raw" "$tmp/plan.txt" "$repo"
strip "$tmp/plan.raw" >"$tmp/plan.txt.out"
"$PYTHON" - "$tmp/plan.txt.out" <<'PY' || exit 1
import sys
text = open(sys.argv[1], encoding='utf-8').read()
header = 'plan · revision 3 · 5 tasks · 1 done · 1 in progress · 2 pending · 1 blocked'
if header not in text:
    raise SystemExit(f'the header is missing or reworded:\n{text}')
for needle in (
    'goal  Ship item 1: tasks and a plan the agent owns',
    '  1  [~]  write-plan-tools',
    '  2  [ ]  prompt',
    '  3  [ ]  tests',
    '  4  [!]  live-run',
    '  5  [x]  read-meta-js',
):
    if needle not in text:
        raise SystemExit(f'the plan lost {needle!r}:\n{text}')
# Row 1 is the in-progress task, not the file's first row (`read-meta-js`).
row = next(line for line in text.split('\n') if line.startswith('  1  '))
if 'write-plan-tools' not in row:
    raise SystemExit(f'row 1 is not the current task: {row!r}')
if not row.rstrip().endswith('main'):
    raise SystemExit(f'row 1 lost its owner column: {row!r}')
# The prompt came back: the next line was typed and accepted after the plan.
if '❯ /exit' not in text:
    raise SystemExit('the console never returned to the prompt after /plan')
PY

# --- 2. the console never writes the plan -------------------------------------
if [ "$(plan_sha "$repo")" != "$before" ]; then
  echo "FAIL: /plan changed .z1/plan.json (the console must never write it)" >&2
  exit 1
fi

# --- 3. `/plan <n>` opens one task, `/plan <id>` is the same row ---------------
printf '/plan 2\n/plan write-plan-tools\n/exit\n' >"$tmp/one.txt"
run_pty "$tmp/one.raw" "$tmp/one.txt" "$repo"
strip "$tmp/one.raw" >"$tmp/one.txt.out"
"$PYTHON" - "$tmp/one.txt.out" <<'PY' || exit 1
import sys
text = open(sys.argv[1], encoding='utf-8').read()
if 'plan · prompt · pending · main' not in text:
    raise SystemExit(f'/plan 2 did not open the second row:\n{text}')
if '  after   read-meta-js (done)' not in text:
    raise SystemExit(f'the edge to read-meta-js is missing:\n{text}')
if '  blocks  tests' not in text:
    raise SystemExit(f'the released task is missing:\n{text}')
if '  note    z1-tools/lib/plan.js' not in text:
    raise SystemExit(f'the note is missing:\n{text}')
if text.count('plan · write-plan-tools · in progress · main') != 1:
    raise SystemExit('the id form did not resolve to the same task exactly once')
PY

# --- 4. an unknown reference is one line, never a dump of the file -------------
printf '/plan tets\n/exit\n' >"$tmp/unknown.txt"
run_pty "$tmp/unknown.raw" "$tmp/unknown.txt" "$repo"
strip "$tmp/unknown.raw" >"$tmp/unknown.txt.out"
"$PYTHON" - "$tmp/unknown.txt.out" <<'PY' || exit 1
import sys
text = open(sys.argv[1], encoding='utf-8').read()
if 'plan · no task "tets"; 5 tasks: 1-5 or an id' not in text:
    raise SystemExit(f'the unknown reference was not reported:\n{text}')
for leaked in ('revision 3', 'write-plan-tools', 'Ship item 1'):
    if leaked in text:
        raise SystemExit(f'the refusal dumped the plan ({leaked!r} appears):\n{text}')
PY

# --- 5. no plan at all is one line --------------------------------------------
empty="$tmp/empty"
mkdir -p "$empty"
git -C "$empty" init -q
printf '/plan\n/exit\n' >"$tmp/none.txt"
run_pty "$tmp/none.raw" "$tmp/none.txt" "$empty" "Z1_DB=$tmp/none.db"
strip "$tmp/none.raw" >"$tmp/none.txt.out"
"$PYTHON" - "$tmp/none.txt.out" <<'PY' || exit 1
import sys
text = open(sys.argv[1], encoding='utf-8').read()
if 'plan · none in this workspace (.z1/plan.json)' not in text:
    raise SystemExit(f'a workspace without a plan did not say so:\n{text}')
if 'revision' in text:
    raise SystemExit(f'a missing plan rendered a table:\n{text}')
PY
if [ -e "$empty/.z1/plan.json" ]; then
  echo "FAIL: /plan created .z1/plan.json in a workspace that had none" >&2
  exit 1
fi

echo "PASS: /plan prints the header and rows (current task first), /plan <n|id> opens one task, an unknown reference is one line, a missing plan is one line, and the console never writes .z1/plan.json"
