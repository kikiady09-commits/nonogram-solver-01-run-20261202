# Nonogram Solver — make.fun entry (nonogram-solver-01-run-20261202)

Build the best nonogram solver, 2 December 2026. Prize $150 over 50
places ($30 / $18 / $12 / ... / $1). Free entry, no entry fee.
Entries open 2026-12-02T12:00:00Z, close 2026-12-04T12:00:00Z.

## What it is

A single-file Node 22 program (`main.ts`, no dependencies, erasable
TypeScript only) that reads a set of 10 nonogram puzzles from
`/input/<id>/puzzle.txt` and writes `/output/<id>/solution.txt`
(`#` filled, `.` empty, one row a line) for each.

Algorithm (written in this session, no copied solver code):

1. **Exact line solving** — each row/column is solved by an automaton DP
   over its block placements (gap / in-block / separator states; two
   blocks must be separated by at least one empty cell; a line may end
   right at its last block). Every cell that is the same in all
   placements is forced.
2. **Propagation** to a fixed point over dirty rows/columns only.
3. **Full probing at the root** — every unknown cell is tried both ways;
   a side that contradicts forces the other value (adopting the whole
   surviving trial grid), and cells both trials agree on are forced too.
   This is what collapses the medium puzzles.
4. **DFS** with balanced branching — the branching cell is the one whose
   filled-share over its line's placements is closest to 1/2 — plus
   single-cell probing at each node.
5. **Deterministic work budgets, never the clock** — budgets are counted
   in line solves, so two runs on the same set produce byte-identical
   output (verified: `diff -r` clean). Big puzzles (60–70 a side) are
   capped hard: they do not fall to this search within any budget that
   fits the 60 s wall (verified: i007 unsolved after 800k line solves,
   and the kit's own reference search also fails on it at 200k).

## Results (practice set, grade-local)

| | Score |
|---|---|
| This entry (grade-local, `--driver process`) | **600,000** — 6/10 solved (i001–i006), passed=1, answered=10 |
| House baseline `line-guess 1.0.0` (same practice set) | 200,000 — 2/10 solved (i001, i003) |

- Two executions: 18.4 s and 18.3 s of the 60 s wall budget (31%).
- L1 regrade reproduced byte for byte (deterministic).
- Repo size: 23,521 bytes of code (limit 1 MiB).
- Eligible: ranked yes, prize yes (transcript gate still runs at submit).
- Unsolved: i007–i010 (60–70 a side). Tried and dropped: plain DFS
  (thrashes), full per-node probing (too costly), min-conflicts local
  search with run-difference energy (stuck ~966 energy, needs 0),
  line-placement branching (too slow per node). A port of a strong
  C solver (nonosolve / pbnsolve, named in the kit's RULES.txt) is the
  remaining idea if the big puzzles are ever attempted.

## Run it locally

```bash
MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Grade-local (from the unpacked kit directory):

```bash
node cli/makefun.mjs grade-local --kit . --bot <path-to-this-dir> --driver process
```

Score the outputs with the kit's sealed scorer:

```bash
MAKEFUN_OUTPUT_DIR=out MAKEFUN_REFERENCE_DIR=<kit>/practice/reference \
  MAKEFUN_SCORES_DIR=scores node <kit>/program/scorer/score.ts
```

## Still needed before submit (do NOT submit yet)

1. **Login as @kikiady09-commits** via the kit's approval link
   (`node cli/makefun.mjs login`), user approves in the browser.
   No keypair / credentials exist in this workspace yet.
2. **Public GitHub repo + commit** under the user's git identity
   (none is configured in this VM — do not invent one), with this
   `main.ts`, `LICENSE` (MIT, from the kit starter) and README;
   `.makefun/owner.json` with the user's Solana wallet, or a linked
   GitHub login (which makes owner.json unnecessary).
3. **Transcript bundle** from the top-level agent session that built
   this entry (`node cli/makefun.mjs bundle ...`), then
   `node cli/makefun.mjs check --kit . --repo <repo> --transcripts ...`
   to pass the transcript gate (thinking_reproduces etc.).
4. Submit before the blind-round cutoffs / deadline 2026-12-04T12:00:00Z.
   Entries open 2026-12-02T12:00:00Z — submit is not possible before that.
