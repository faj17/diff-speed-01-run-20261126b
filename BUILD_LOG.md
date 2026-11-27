# BUILD LOG — fast-diff (diff-speed-01-run-20261126)

Entry: a faster drop-in for makefun-diff 1.0.0. `solve.js` exports `run(input)`;
`main.ts` is the harness program (same driver shape as the house baseline,
including `--no-incremental-marking`).

## Dev grade

- Practice set: **4/4 identical** to `practice/reference/expected.json`
  (byte-for-byte, every case).
- `grade-local` (kit dir, `--driver process`):
  `scores {"cases_passed":4,"cases_total":4,"passed":1}`, checks 4 of 4 points,
  L1 regrade reproduced byte for byte.
  `result_sha256 b5b0f9b85e8c4d80f13423973c3948f838aeec54d3bced5a396e63360903a99b`
  (note: the kit warns this cannot equal the server's, because the server
  harness runs Node v26.13.1 and this machine runs v24.22.1).
- `node --check solve.js` passes. `main.ts` runs under Node 24.22.1 as
  `node main.ts` (type-stripping) with `MAKEFUN_INPUT_DIR` /
  `MAKEFUN_OUTPUT_DIR` set; the harness runs Node 22.18+ the same way.

## How it works

Same search as the reference, same script: common prefix, then common
suffix, then Myers greedy search with the deletion-wins tie-break, first
path to both ends. The speed comes from the bookkeeping, not from a
different algorithm:

- Lines are interned once per case to integer ids (one `Map` for both
  texts); every comparison in the search is an integer comparison.
- The search keeps its state in one flat typed array, one row per edit
  depth `d` (row `d` at offset `d*d`), holding `V = x + 1` per diagonal
  (one past the furthest old line reached, after its run of equal lines),
  or a sentinel for a diagonal never reached. No path objects are
  allocated at all. Storing `V` makes both liveness checks a single
  comparison, and the two edge diagonals (one predecessor each) are
  handled outside the inner loop.
- The history is a `Uint16Array` whenever `max(n, m) < 65534` (the
  generator caps texts at 40,000 lines, so this always applies to scored
  cases; DEAD is then 65535), halving the memory the search touches; wider
  texts fall back to an `Int32Array` with DEAD `2^30`.
- The script is recovered by walking the rows backwards with the same
  candidate rule the forward search used, so the walk retraces the first
  path that reached both ends, tie-break included.
- The patch is built from flat `[kind, count]` runs and joined once.
- Nothing is cached between cases: each `run()` tokenizes, interns,
  searches and formats its own input from scratch. No network, no installs.

Two bugs found and fixed during development (both caught by small
differential tests against the reference before the practice run):

1. The missing-candidate fallback for the tie-break must be `-2`, not `-1`:
   a real insertion's reach can be `-1` (its path consumed no old line
   yet), so `-1` let a missing deletion win a tie.
2. The `DEAD` sentinel (`2^30`) satisfies the termination check, so a dead
   diagonal could be reported as reaching both ends; termination now
   excludes `DEAD`.

A no-interning variant (Myers directly on split line strings) was tried
and rejected: it was no faster, and it is wrong — a bare last line `"x"`
and a mid line `"x\n"` compare equal as parts but are different lines to
the reference. A plain-object interning table was also tried: no
measurable gain over `Map`, and a `"__proto__"` line would break it.

## Timing vs the house baseline (practice set, 4 cases)

Machine: this VM, Node v24.22.1, shared 1.5 CPU. CPU time is
`process.cpuUsage()` user+system. "Steady" runs `run()` in-process
(warm JIT); "cold" runs `main.ts` in a fresh `node` process per rep
(includes startup, JSON parse of cases, JIT) — the closer proxy for the
final heat, which runs each entry in a fresh one-CPU container.

| measurement | fast-diff (mean) | makefun-diff baseline (mean) | speedup |
|---|---|---|---|
| steady, 4 cases | 463.1 ms (7 reps: 539.9, 483.6, 467.0, 454.1, 455.8, 417.6, 423.7) | 1404.2 ms (5 reps: 1472.4, 1349.1, 1421.6, 1453.8, 1323.9) | **3.03x** |
| cold process, 4 cases | 733.5 ms (5 reps: 710.0, 682.6, 737.7, 809.6, 727.5) | 1709.5 ms (5 reps: 1730.0, 1704.9, 1685.6, 1718.2, 1708.6) | **2.33x** |

Per case (steady): fast-diff ~116 ms, baseline ~351 ms. Edit distances on
the practice set: D = 3793, 3979, 3477, 3739 (deleted+inserted from the
expected headers). The search is ~7M diagonal steps per case; the
reference spends most of its time allocating a path object per step.

## Edge-case results

65/65 differential tests pass against the reference vendor code
(`baselines/makefun-diff/vendor/makefun-diff/index.js`), byte-for-byte.
Covered: empty/empty, one side empty, one-line texts, no trailing newline
on either or both sides, newline vs no-newline, CRLF identical / CRLF vs
LF / lost `\r`, `\r` inside lines, blank lines, trailing blanks, prefix
texts, swapped adjacent lines, doubled lines, repeated runs grown/shrunk,
all-different texts (short and 5,000 lines), identical 1,000-line text,
moved blocks, Unicode, tabs, 10,000-char lines, 30 seeded random
generator-style cases (with CRLF, bare endings, point edits, block
moves), a 20,000-line repeated-pattern text, a 12,000-line text with
D > 4095 (exercises history growth), and a 70,000-line text (exercises
the Int32 history fallback for `n >= 65534`).

## Rubric self-score

- Gate: every answer identical to makefun-diff 1.0.0 — **1/1**
  (4/4 practice cases, 65/65 edge cases, grade-local passed: 1).
- Ranking: CPU time, least first; beat the house baseline at 95%
  confidence — **1/1** on the evidence here: cold-process means 733.5 ms
  vs 1709.5 ms over 5 reps each (every fast-diff rep faster than every
  baseline rep; speedup 2.33x cold, 3.03x steady). Final-heat timing is
  the server's, on its own machine and scored set; this is a dev-machine
  measurement, not a guarantee.

## Commands run

```sh
# baseline reference timing (steady, in-process bench)
node /tmp/diffbench/bench.mjs /tmp/diffbench/baseline/solve.js 3
# entry timing (steady)
node /tmp/diffbench/bench.mjs /home/hatch/workspace/makefun/diff-speed-01-run-20261126b/solve.js 5
# cold-process timing (fresh node per rep, via a wrapper reporting process.cpuUsage)
node /tmp/diffbench/cold.mjs /home/hatch/workspace/makefun/diff-speed-01-run-20261126b 5
node /tmp/diffbench/cold.mjs /tmp/diffbench/baseline 5
# syntax + small differential tests
node --check solve.js
node /tmp/diffbench/dbg.mjs
# edge-case suite (65 cases vs the reference vendor code)
node /tmp/diffbench/edge.mjs
# kit local grading
cd /home/hatch/workspace/makefun/diff-speed-01-run-20261126-kit
node cli/makefun.mjs grade-local --kit . --bot /home/hatch/workspace/makefun/diff-speed-01-run-20261126b --driver process
```

## Files

- `solve.js` (13,535 bytes) — the entry
- `main.ts` (1,230 bytes) — the harness program
- `LICENSE` (MIT), `README.md`, `BUILD_LOG.md` (this file)
- Entry files total 17,472 bytes (well under the 1 MiB repository cap).
  The workdir also holds `competition.json` / `requirements.json`, placed
  there by the coordinator before this build; they are not part of the
  entry's code.

## Status

DONE. Built only; nothing pushed, nothing submitted.
