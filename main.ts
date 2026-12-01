// Nonogram solver — my own implementation (written in this session).
// Algorithm: exact line solving by automaton DP over block placements,
// constraint propagation to a fixed point, probing on the most
// constrained line, then deterministic depth-first search. No clock, no
// randomness: every decision is ordered and every budget is counted in
// work units, so two runs on the same set produce byte-identical output.
//
// Input:  /input/<id>/puzzle.txt  (or MAKEFUN_INPUT_DIR)
// Output: /output/<id>/solution.txt, '#' filled, '.' empty, one row a line.
//
// A set holds 10 puzzles and the whole run has one 60 s wall budget in
// the sandbox (1 CPU), so the search budget is counted in propagation
// steps and sized per puzzle; a puzzle that exhausts its budget still
// writes a valid-format grid (0 points for that instance, but answered).

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// ---------------------------------------------------------------------------
// One line's automaton, built once per distinct clue and cached.
// States: gap j (0..k, gap before block j; gap k is after the last block)
// and in-block states (block j, offset t). Transitions on a cell value:
//   gap j --EMPTY--> gap j ; gap j --FILLED--> block j offset 0 (j < k)
//   block (j,t) --FILLED--> block (j,t+1), or gap j+1 when the block ends
//   block (j,t) --EMPTY--> impossible
// ---------------------------------------------------------------------------
class LineAutomaton {
  S: number;
  accept: number; // gap k: all blocks placed, trailing empties allowed
  transF: Int32Array;
  transE: Int32Array;
  constructor(clue: number[]) {
    const k = clue.length;
    this.accept = k;
    // In-block states are t = 1..len-1: t filled cells of block j have
    // been consumed and the block is still open. Entering a block from
    // gap j on a FILLED cell consumes that cell, so it lands in state
    // t = 1 (or straight in the separator state when len is 1).
    // After a block ends, the automaton enters sep_{j+1}: the next cell
    // MUST be empty (blocks need a one-cell separator), and only then
    // does it reach gap j+1. Without this, two blocks could touch and
    // merge into one longer block.
    const sep = (j: number): number => k + 1 + (j - 1); // j = 1..k
    const base = new Int32Array(k + 1);
    let s = 2 * k + 1;
    for (let j = 0; j < k; j++) {
      base[j] = s;
      s += Math.max(0, clue[j]! - 1);
    }
    this.S = s;
    this.transF = new Int32Array(s).fill(-1);
    this.transE = new Int32Array(s).fill(-1);
    for (let j = 0; j <= k; j++) this.transE[j] = j; // gaps stay on EMPTY
    for (let j = 1; j <= k; j++) this.transE[sep(j)] = j; // separator -> gap
    for (let j = 0; j < k; j++) {
      const len = clue[j]!;
      this.transF[j] = len === 1 ? sep(j + 1) : base[j]!;
    }
    for (let j = 0; j < k; j++) {
      const len = clue[j]!;
      for (let t = 1; t < len; t++) {
        const id = base[j]! + (t - 1);
        this.transF[id] = t + 1 < len ? id + 1 : sep(j + 1);
      }
    }
  }
}

class LineSolver {
  // Scratch, reused across calls (max line 70, max states ~200).
  fwd = new Uint8Array(71 * 200);
  bwd = new Uint8Array(71 * 200);
  fwdC = new Float64Array(71 * 200);
  bwdC = new Float64Array(71 * 200);
  // Work spent, counted in line solves (the same unit the kit uses).
  // Every budget in this program is counted in this unit, never in
  // wall time, so two runs on the same set are identical.
  work = 0;

  // Placement statistics for branching: the capped number of placements
  // of this line, and per unknown cell the capped number of placements
  // where it is filled. Null when the line has no placement.
  placementStats(line: Int8Array, auto: LineAutomaton): { total: number; filledCount: Float64Array } | null {
    const L = line.length;
    const S = auto.S;
    const transF = auto.transF;
    const transE = auto.transE;
    const acceptState = auto.accept;
    const acceptSep = 2 * acceptState;
    const CAP = 1e12;
    const W = S;
    const fwdC = this.fwdC;
    const bwdC = this.bwdC;
    fwdC.fill(0, 0, (L + 1) * W);
    bwdC.fill(0, 0, (L + 1) * W);
    fwdC[0] = 1;
    for (let i = 0; i < L; i++) {
      const known = line[i]!;
      const row = i * W;
      const nxt = (i + 1) * W;
      for (let st = 0; st < S; st++) {
        const c = fwdC[row + st];
        if (!c) continue;
        if (known !== FILLED) {
          const ns = transE[st]!;
          if (ns >= 0) fwdC[nxt + ns] = Math.min(CAP, fwdC[nxt + ns] + c);
        }
        if (known !== EMPTY) {
          const ns = transF[st]!;
          if (ns >= 0) fwdC[nxt + ns] = Math.min(CAP, fwdC[nxt + ns] + c);
        }
      }
    }
    const total = fwdC[L * W + acceptState] + fwdC[L * W + acceptSep];
    if (!total) return null;
    bwdC[L * W + acceptState] = 1;
    bwdC[L * W + acceptSep] = 1;
    for (let i = L - 1; i >= 0; i--) {
      const known = line[i]!;
      const row = i * W;
      const nxt = (i + 1) * W;
      for (let st = 0; st < S; st++) {
        let c = 0;
        if (known !== FILLED) {
          const ns = transE[st]!;
          if (ns >= 0) c += bwdC[nxt + ns];
        }
        if (known !== EMPTY) {
          const ns = transF[st]!;
          if (ns >= 0) c += bwdC[nxt + ns];
        }
        bwdC[row + st] = Math.min(CAP, c);
      }
    }
    const filledCount = new Float64Array(L);
    for (let i = 0; i < L; i++) {
      if (line[i]! !== UNKNOWN) continue;
      const row = i * W;
      const nxt = (i + 1) * W;
      let c = 0;
      for (let st = 0; st < S; st++) {
        const f = fwdC[row + st];
        if (!f) continue;
        const ns = transF[st]!;
        if (ns >= 0) c = Math.min(CAP, c + f * bwdC[nxt + ns]);
      }
      filledCount[i] = c;
    }
    return { total, filledCount };
  }

  // Solve one line in place. `line` holds UNKNOWN/FILLED/EMPTY.
  // Returns 0 = no change, 1 = changed, -1 = contradiction.
  solve(line: Int8Array, auto: LineAutomaton): number {
    this.work++;
    const L = line.length;
    const S = auto.S;
    const transF = auto.transF;
    const transE = auto.transE;
    const acceptState = auto.accept;
    const W = S;
    const fwd = this.fwd;
    const bwd = this.bwd;
    fwd.fill(0, 0, (L + 1) * W);
    bwd.fill(0, 0, (L + 1) * W);
    fwd[0] = 1; // start state: gap 0 at position 0
    for (let i = 0; i < L; i++) {
      const known = line[i]!;
      const row = i * W;
      const nxt = (i + 1) * W;
      for (let st = 0; st < S; st++) {
        if (!fwd[row + st]) continue;
        if (known !== FILLED) {
          const ns = transE[st]!;
          if (ns >= 0) fwd[nxt + ns] = 1;
        }
        if (known !== EMPTY) {
          const ns = transF[st]!;
          if (ns >= 0) fwd[nxt + ns] = 1;
        }
      }
    }
    // Accept: gap k, or sep_k (the line may end right at the last block).
    const acceptSep = 2 * acceptState;
    if (!fwd[L * W + acceptState] && !fwd[L * W + acceptSep]) return -1; // no placement fits
    bwd[L * W + acceptState] = 1;
    bwd[L * W + acceptSep] = 1;
    for (let i = L - 1; i >= 0; i--) {
      const known = line[i]!;
      const row = i * W;
      const nxt = (i + 1) * W;
      for (let st = 0; st < S; st++) {
        let ok = 0;
        if (known !== FILLED) {
          const ns = transE[st]!;
          if (ns >= 0 && bwd[nxt + ns]) ok = 1;
        }
        if (!ok && known !== EMPTY) {
          const ns = transF[st]!;
          if (ns >= 0 && bwd[nxt + ns]) ok = 1;
        }
        bwd[row + st] = ok;
      }
    }
    let changed = 0;
    for (let i = 0; i < L; i++) {
      if (line[i]! !== UNKNOWN) continue;
      const row = i * W;
      const nxt = (i + 1) * W;
      let canF = false;
      let canE = false;
      for (let st = 0; st < S; st++) {
        if (!fwd[row + st]) continue;
        const nsF = transF[st]!;
        if (nsF >= 0 && bwd[nxt + nsF]) canF = true;
        const nsE = transE[st]!;
        if (nsE >= 0 && bwd[nxt + nsE]) canE = true;
        if (canF && canE) break;
      }
      if (!canF && !canE) return -1;
      if (canF && !canE) {
        line[i] = FILLED;
        changed = 1;
      } else if (canE && !canF) {
        line[i] = EMPTY;
        changed = 1;
      }
    }
    return changed;
  }
}

// ---------------------------------------------------------------------------
// Puzzle: propagation + probing + DFS.
// ---------------------------------------------------------------------------
class Puzzle {
  width: number;
  height: number;
  rows: number[][];
  cols: number[][];
  rowAuto: LineAutomaton[];
  colAuto: LineAutomaton[];
  grid: Int8Array;
  ls = new LineSolver();
  workLimit: number; // line solves allowed for this puzzle
  lineBuf = new Int8Array(70);
  debug: boolean;

  constructor(width: number, height: number, rows: number[][], cols: number[][]) {
    this.width = width;
    this.height = height;
    this.rows = rows;
    this.cols = cols;
    const cache = new Map<string, LineAutomaton>();
    const auto = (clue: number[]): LineAutomaton => {
      const key = clue.join(',');
      let a = cache.get(key);
      if (!a) {
        a = new LineAutomaton(clue);
        cache.set(key, a);
      }
      return a;
    };
    this.rowAuto = rows.map(auto);
    this.colAuto = cols.map(auto);
    this.grid = new Int8Array(width * height);
    const area = width * height;
    this.workLimit = area <= 900 ? 20000 : area <= 2500 ? 400000 : 100000;
    // Big puzzles (60-70 a side) do not fall to propagation + probing +
    // DFS within any budget that fits the set's 60 s wall (verified:
    // i007 unsolved after 800k work), so their budget is capped hard
    // and the remaining wall is not burned on them.
    // Global work budget for the whole set (60 s wall in the sandbox):
    // once the set has spent enough, later puzzles only propagate.
    if (totalWork > 500000) this.workLimit = 1000;
    this.debug = process.env.MAKEFUN_DEBUG === '1';
  }

  // Propagate to a fixed point, starting from the given dirty lines
  // (null = all lines). Returns 'solved' | 'stuck' | 'contradiction'.
  propagate(grid: Int8Array, seedRow: number, seedCol: number): string {
    const W = this.width;
    const H = this.height;
    const rowDirty = new Uint8Array(H);
    const colDirty = new Uint8Array(W);
    if (seedRow < 0) {
      rowDirty.fill(1);
      colDirty.fill(1);
    } else {
      rowDirty[seedRow] = 1;
      colDirty[seedCol] = 1;
    }
    for (;;) {
      let changed = false;
      for (let y = 0; y < H; y++) {
        if (!rowDirty[y]) continue;
        rowDirty[y] = 0;
        const line = this.lineBuf.subarray(0, W);
        for (let x = 0; x < W; x++) line[x] = grid[y * W + x]!;
        const r = this.ls.solve(line, this.rowAuto[y]!);
        if (r < 0) return 'contradiction';
        if (r > 0) {
          changed = true;
          for (let x = 0; x < W; x++) {
            if (grid[y * W + x] !== line[x]) {
              grid[y * W + x] = line[x]!;
              colDirty[x] = 1;
            }
          }
        }
      }
      for (let x = 0; x < W; x++) {
        if (!colDirty[x]) continue;
        colDirty[x] = 0;
        const line = this.lineBuf.subarray(0, H);
        for (let y = 0; y < H; y++) line[y] = grid[y * W + x]!;
        const r = this.ls.solve(line, this.colAuto[x]!);
        if (r < 0) return 'contradiction';
        if (r > 0) {
          changed = true;
          for (let y = 0; y < H; y++) {
            if (grid[y * W + x] !== line[y]) {
              grid[y * W + x] = line[y]!;
              rowDirty[y] = 1;
            }
          }
        }
      }
      if (!changed) break;
    }
    for (let i = 0; i < W * H; i++) if (grid[i] === UNKNOWN) return 'stuck';
    return 'solved';
  }

  // The line (row or column) with the fewest unknown cells (>0).
  // Returns { isRow, idx, unknowns, cells: [positions] }.
  mostConstrainedLine(grid: Int8Array): { isRow: boolean; idx: number; cells: number[] } | null {
    const W = this.width;
    const H = this.height;
    let best: { isRow: boolean; idx: number; cells: number[] } | null = null;
    for (let y = 0; y < H; y++) {
      const cells: number[] = [];
      for (let x = 0; x < W; x++) if (grid[y * W + x] === UNKNOWN) cells.push(x);
      if (cells.length > 0 && (!best || cells.length < best.cells.length)) best = { isRow: true, idx: y, cells };
    }
    for (let x = 0; x < W; x++) {
      const cells: number[] = [];
      for (let y = 0; y < H; y++) if (grid[y * W + x] === UNKNOWN) cells.push(y);
      if (cells.length > 0 && (!best || cells.length < best.cells.length)) best = { isRow: false, idx: x, cells };
    }
    return best;
  }

  // Pick the branching cell: among the lines with the fewest unknown
  // cells, take the one with the fewest placements, and inside it the
  // unknown cell whose filled-share over placements is closest to 1/2
  // (the most balanced split prunes best). Returns [x, y, tryFilled].
  pickBranch(grid: Int8Array): [number, number, boolean] {
    const W = this.width;
    const H = this.height;
    // Candidate lines: fewest unknowns first (at most 6 lines examined).
    const cands: { isRow: boolean; idx: number; unknowns: number }[] = [];
    for (let y = 0; y < H; y++) {
      let u = 0;
      for (let x = 0; x < W; x++) if (grid[y * W + x] === UNKNOWN) u++;
      if (u > 0) cands.push({ isRow: true, idx: y, unknowns: u });
    }
    for (let x = 0; x < W; x++) {
      let u = 0;
      for (let y = 0; y < H; y++) if (grid[y * W + x] === UNKNOWN) u++;
      if (u > 0) cands.push({ isRow: false, idx: x, unknowns: u });
    }
    cands.sort((a, b) => a.unknowns - b.unknowns);
    let best: { x: number; y: number; filledFirst: boolean; balance: number } | null = null;
    for (const c of cands.slice(0, 6)) {
      const len = c.isRow ? W : H;
      const line = this.lineBuf.subarray(0, len);
      for (let i = 0; i < len; i++) line[i] = c.isRow ? grid[c.idx * W + i]! : grid[i * W + c.idx]!;
      const stats = this.ls.placementStats(line, c.isRow ? this.rowAuto[c.idx]! : this.colAuto[c.idx]!);
      if (!stats || stats.total <= 1) continue;
      for (let i = 0; i < len; i++) {
        if (line[i] !== UNKNOWN) continue;
        const share = stats.filledCount[i]! / stats.total;
        const balance = Math.abs(share - 0.5);
        if (!best || balance < best.balance) {
          best = {
            x: c.isRow ? i : c.idx,
            y: c.isRow ? c.idx : i,
            filledFirst: share >= 0.5,
            balance,
          };
        }
      }
      if (best && best.balance < 0.05) break; // near-perfect split, good enough
    }
    if (best) return [best.x, best.y, best.filledFirst];
    // Fallback: first unknown cell, filled first.
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++)
        if (grid[y * W + x] === UNKNOWN) return [x, y, true];
    return [0, 0, true];
  }

  // Depth-first search. At each stuck node, first probe the single best
  // branching cell both ways: a value that contradicts forces the other
  // value for free. Only if both survive do we branch on that cell.
  // Returns true when grid holds a full solution.
  // Full probing at the root: try every unknown cell both ways.
  // - One side contradicts: the other value is forced.
  // - Both trials agree on some other cell: that cell is forced too
  //   (this agreement step is what collapses medium puzzles that line
  //   solving alone leaves almost untouched).
  // Repeat passes until a full pass moves nothing. Capped by probeBudget
  // (work units). Returns 'solved' | 'stuck' | 'contradiction'.
  probeRoot(grid: Int8Array, probeBudget: number): string {
    const W = this.width;
    const H = this.height;
    const startWork = this.ls.work;
    let dbgTrials = 0;
    let dbgContra = 0;
    let dbgAgree = 0;
    let dbgPasses = 0;
    const dbgDone = () => {
      if (this.debug) process.stderr.write(`  probeRoot: passes=${dbgPasses} trials=${dbgTrials} contra=${dbgContra} agreeCells=${dbgAgree} work=${this.ls.work - startWork}\n`);
    };
    // One pass scans every unknown cell in order, adopting moves as it
    // goes and KEEPING scanning (never restarting the pass): later
    // trials in the same pass start from a more decided grid, which is
    // what makes probing collapse a puzzle instead of crawling.
    for (let moved = true; moved; ) {
      moved = false;
      dbgPasses++;
      const status = this.propagate(grid, -1, -1);
      if (status !== 'stuck') {
        dbgDone();
        return status;
      }
      const unknowns: number[] = [];
      for (let i = 0; i < W * H; i++) if (grid[i] === UNKNOWN) unknowns.push(i);
      for (const idx of unknowns) {
        if (grid[idx] !== UNKNOWN) continue;
        if (this.ls.work - startWork > probeBudget) {
          dbgDone();
          return 'stuck';
        }
        const y = Math.floor(idx / W);
        const x = idx % W;
        dbgTrials++;
        const copyF = grid.slice();
        copyF[idx] = FILLED;
        const stF = this.propagate(copyF, y, x);
        if (stF === 'solved') {
          grid.set(copyF);
          dbgDone();
          return 'solved';
        }
        const copyE = grid.slice();
        copyE[idx] = EMPTY;
        const stE = this.propagate(copyE, y, x);
        if (stE === 'solved') {
          grid.set(copyE);
          dbgDone();
          return 'solved';
        }
        if (stF === 'contradiction' && stE === 'contradiction') {
          dbgDone();
          return 'contradiction';
        }
        if (stF === 'contradiction') {
          // FILLED is impossible: adopt the whole EMPTY trial grid,
          // deductions and all, not just the forced cell.
          grid.set(copyE);
          dbgContra++;
          moved = true;
          continue;
        }
        if (stE === 'contradiction') {
          grid.set(copyF);
          dbgContra++;
          moved = true;
          continue;
        }
        // Both trials stuck: adopt every cell they agree on, then
        // propagate the main grid so the new cells cascade.
        let agreed = 0;
        for (const j of unknowns) {
          if (j !== idx && grid[j] === UNKNOWN && copyF[j] !== UNKNOWN && copyF[j] === copyE[j]) {
            grid[j] = copyF[j]!;
            agreed++;
          }
        }
        if (agreed > 0) {
          dbgAgree += agreed;
          moved = true;
          const st = this.propagate(grid, -1, -1);
          if (st !== 'stuck') {
            dbgDone();
            return st;
          }
        }
      }
    }
    dbgDone();
    return 'stuck';
  }

  search(grid: Int8Array, seedRow: number, seedCol: number): boolean {
    for (;;) {
      if (this.ls.work > this.workLimit) return false;
      const status = this.propagate(grid, seedRow, seedCol);
      if (status === 'contradiction') return false;
      if (status === 'solved') return true;
      seedRow = -1;
      seedCol = -1;
      const [x, y, filledFirst] = this.pickBranch(grid);
      const idx = y * this.width + x;
      // Probe: try the less likely value first; if it contradicts, adopt
      // the whole surviving trial grid (deductions and all) and loop
      // without branching.
      const order = filledFirst ? [EMPTY, FILLED] : [FILLED, EMPTY];
      let adoptCopy: Int8Array | null = null;
      let solvedCopy: Int8Array | null = null;
      const tried: { v: number; copy: Int8Array; st: string }[] = [];
      for (const v of order) {
        if (this.ls.work > this.workLimit) return false;
        const copy = grid.slice();
        copy[idx] = v;
        const st = this.propagate(copy, y, x);
        tried.push({ v, copy, st });
        if (st === 'solved') {
          solvedCopy = copy;
          break;
        }
        if (st === 'contradiction') break;
      }
      if (solvedCopy) {
        grid.set(solvedCopy);
        return true;
      }
      if (tried.length === 2) {
        const [a, b] = tried as [{ v: number; copy: Int8Array; st: string }, { v: number; copy: Int8Array; st: string }];
        if (a.st === 'contradiction') adoptCopy = b.copy;
        else if (b.st === 'contradiction') adoptCopy = a.copy;
      } else if (tried.length === 1 && tried[0]!.st === 'contradiction') {
        // Only the first value was tried and it contradicted: the other
        // value is forced; set it and let the loop propagate.
        grid[idx] = tried[0]!.v === FILLED ? EMPTY : FILLED;
        continue;
      }
      if (adoptCopy) {
        grid.set(adoptCopy);
        continue; // re-propagate with the adopted grid, no branch spent
      }
      // Both values survive: branch, majority value first.
      const branchOrder = filledFirst ? [FILLED, EMPTY] : [EMPTY, FILLED];
      for (const v of branchOrder) {
        const copy = grid.slice();
        copy[idx] = v;
        if (this.search(copy, y, x)) {
          grid.set(copy);
          return true;
        }
        if (this.ls.work > this.workLimit) return false;
      }
      return false;
    }
  }

  solve(): Int8Array {
    const grid = this.grid;
    // 1) Line propagation, then full probing at the root (half the budget).
    // 2) DFS with balanced branching + single-cell probing.
    const st = this.probeRoot(grid, Math.floor(this.workLimit / 2));
    if (this.debug) {
      let u = 0;
      for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) u++;
      process.stderr.write(`  after probeRoot: status=${st} work=${this.ls.work} unknowns=${u}\n`);
    }
    if (st !== 'solved') this.search(grid, -1, -1);
    totalWork += this.ls.work;
    if (this.debug) {
      const solved = grid.every((c) => c !== UNKNOWN);
      process.stderr.write(`puzzle ${this.width}x${this.height} work=${this.ls.work} solved=${solved}\n`);
    }
    return grid;
  }
}

// ---------------------------------------------------------------------------
// Driver: one set, /input/<id>/puzzle.txt -> /output/<id>/solution.txt.
// ---------------------------------------------------------------------------
function parsePuzzle(text: string): { width: number; height: number; rows: number[][]; cols: number[][] } {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0]!.split(' ').map(Number);
  const clue = (l: string): number[] => (l.trim() === '0' ? [] : l.trim().split(' ').map(Number));
  const rows = lines.slice(1, 1 + height!).map(clue);
  const cols = lines.slice(1 + height!, 1 + height! + width!).map(clue);
  return { width: width!, height: height!, rows, cols };
}

function gridText(grid: Int8Array, width: number, height: number): string {
  const out: string[] = [];
  for (let y = 0; y < height; y++) {
    let row = '';
    for (let x = 0; x < width; x++) row += grid[y * width + x] === FILLED ? '#' : '.';
    out.push(row);
  }
  return out.join('\n') + '\n';
}

// Work spent so far across the whole set (deterministic unit).
let totalWork = 0;

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const p = parsePuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8'));
  const puzzle = new Puzzle(p.width, p.height, p.rows, p.cols);
  const grid = puzzle.solve();
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), gridText(grid, p.width, p.height));
}
