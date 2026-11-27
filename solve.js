// fast-diff: a fast drop-in for makefun-diff 1.0.0 (MIT).
//
// run(input) returns exactly what makefun-diff 1.0.0's diffPatch returns for
// input { old, new }: make.fun's own patch of the two texts, as one string.
// The rule, stated in the reference's header and followed here literally:
// lines are cut after every "\n" only; the common prefix of lines is kept,
// then the common suffix of what is left; between them Myers's greedy search
// keeps, on each diagonal, the path reaching furthest into the old text, and
// on a deletion/insertion tie the deletion's path wins; it never moves past
// either text's end, prunes no edge diagonal, and follows every run of equal
// lines as far as it goes; the first path to reach both ends is the script.
// The patch header, hunk headers, context of 3 kept lines, deletions before
// insertions in each change run, and the "%" line after a line with no final
// newline are all as the reference writes them.
//
// Speed comes from doing the same search without the reference's cost:
// lines are interned to integer ids once (a Map from line string to id, so
// every later comparison is an integer comparison), and the search keeps its
// state in one flat Int32Array, one row per edit depth d, where row d starts
// at offset d*d and holds, for each diagonal k, V = x + 1 (one past the
// furthest old line reached on k, after its run of equal lines), or a large
// sentinel for a diagonal the search never reached. Storing V instead of x
// makes both liveness checks a single comparison (a dead diagonal, and one
// that already consumed its text, both fail them), and the two edge
// diagonals of each depth, which have only one predecessor, are handled
// outside the inner loop, so the inner loop is a tight run over the
// diagonals that have two. The script is recovered by walking those rows
// backwards with the same candidate rule the forward search used, which
// reproduces its script exactly, including its tie-break. The patch is
// built from flat [kind, count] runs and joined once.

/** The patch's first word. */
export const FORMAT = 'makefun-diff/1';

/** The kept lines a hunk shows before and after each change run. */
export const CONTEXT = 3;

// Run kinds, as small integers so runs pack into one flat array.
const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/** A diagonal the search never reached. Larger than any line count, so a
 *  stored sentinel fails both liveness checks (V < n, V - k <= m). It is
 *  chosen inside myersRuns, next to the history's width (see there). */

/** A text's lines, each with its "\n" (the last one without, when the text does not end in one). */
function tokenize(text) {
  const parts = text.split('\n');
  const last = parts.length - 1;
  const lines = new Array(last + (parts[last] !== '' ? 1 : 0));
  for (let i = 0; i < last; i++) lines[i] = parts[i] + '\n';
  if (parts[last] !== '') lines[last] = parts[last];
  return lines;
}

/** Fill ids[i] with the interned id of lines[i], sharing one map for both texts. */
function internLines(lines, map, ids) {
  for (let i = 0; i < lines.length; i++) {
    const s = lines[i];
    let id = map.get(s);
    if (id === undefined) {
      id = map.size;
      map.set(s, id);
    }
    ids[i] = id;
  }
}

// ---------------------------------------------------------------- Myers's search

/**
 * The edit runs of the middle slices a into b, as a flat array
 * [kind, count, kind, count, ...] in order, kinds KEEP/DELETE/INSERT.
 * This is the reference's editRuns on the same slices: the same greedy
 * search, the same deletion-wins tie-break, the same first path to reach
 * both ends; only the bookkeeping differs (typed V rows instead of path
 * objects), so the runs it returns are the reference's runs.
 *
 * V-space: a row stores V = x + 1, one past the furthest old line reached.
 * A deletion from (d-1, k-1) reaches x = V_down, an insertion from
 * (d-1, k+1) reaches x = V_up - 1, so the deletion wins exactly when
 * V_down >= V_up - 1; the step's new V is V_down + 1 after a deletion and
 * V_up after an insertion, and the run of equal lines then advances V
 * while a[V] === b[V - k] (V and V - k are the next old and new lines).
 */
function myersRuns(a, b) {
  const n = a.length;
  const m = b.length;

  // One flat history: row d starts at d*d and holds, for each diagonal
  // k in [-d, d] step 2, the V the search reached on k after following its
  // run of equal lines (DEAD where the search never reached). Row d has
  // 2d+1 entries, so rows 0..d need (d+1)^2. V never exceeds max(n, m);
  // with the generator's at most 40000 lines it fits in 16 bits, so a
  // Uint16 history halves the memory the search touches (DEAD is then
  // 65535, still above every real V and failing both liveness checks);
  // wider texts fall back to an Int32 history with DEAD 2^30.
  let cap = 4096;
  const wide = n >= 65534 || m >= 65534;
  const DEAD = wide ? 1 << 30 : 65535;
  let hist = wide ? new Int32Array(cap * cap) : new Uint16Array(cap * cap);

  // d = 0: the path from the start, following equal lines as far as they go.
  let v = 0;
  while (v < n && v < m && a[v] === b[v]) v++;
  hist[0] = v;
  let dFound = -1;
  let kFound = 0;
  let vFound = v;
  if (v >= n && v >= m) {
    dFound = 0;
    vFound = v;
  }

  for (let d = 1; dFound < 0 && d <= n + m; d++) {
    if ((d + 1) * (d + 1) > hist.length) {
      const ncap = cap * 2;
      const nh = wide ? new Int32Array(ncap * ncap) : new Uint16Array(ncap * ncap);
      nh.set(hist);
      hist = nh;
      cap = ncap;
    }
    const basePrev = (d - 1) * (d - 1);
    const baseCur = d * d;
    // k = -d: insertion only, from row d-1 diagonal -d+1 (index basePrev).
    {
      const vUp = hist[basePrev];
      let nv;
      if (vUp + d <= m) {
        nv = vUp;
        let yn = nv + d;
        while (nv < n && yn < m && a[nv] === b[yn]) {
          nv++;
          yn++;
        }
      } else {
        nv = DEAD;
      }
      hist[baseCur] = nv;
      if (nv !== DEAD && nv >= n && nv + d >= m) {
        dFound = d;
        kFound = -d;
        vFound = nv;
      }
    }
    if (dFound < 0) {
      // Interior diagonals, each with two predecessors; running indices
      // into the previous row (diagonals k-1, k+1) and this row (k).
      let iDown = basePrev;
      let iUp = basePrev + 2;
      let iCur = baseCur + 2;
      for (let k = -d + 2; k <= d - 2; k += 2, iDown += 2, iUp += 2, iCur += 2) {
        const vDown = hist[iDown];
        const vUp = hist[iUp];
        const canRemove = vDown < n;
        const canAdd = vUp - k <= m;
        if (!canRemove && !canAdd) {
          hist[iCur] = DEAD;
          continue;
        }
        // The candidate further into the old text, the deletion when both
        // reach one point: exactly the reference's tie-break. The -2
        // fallback is below every real reach (an insertion's can be -1,
        // when its path consumed no old line yet), so a candidate that
        // cannot move never wins.
        const byDeletion = canRemove ? vDown : -2;
        const byInsertion = canAdd ? vUp - 1 : -2;
        let nv = byDeletion >= byInsertion ? vDown + 1 : vUp;
        let yn = nv - k;
        while (nv < n && yn < m && a[nv] === b[yn]) {
          nv++;
          yn++;
        }
        hist[iCur] = nv;
        if (nv !== DEAD && nv >= n && yn >= m) {
          dFound = d;
          kFound = k;
          vFound = nv;
          break;
        }
      }
    }
    if (dFound < 0) {
      // k = d: deletion only, from row d-1 diagonal d-1 (index basePrev + 2(d-1)).
      const vDown = hist[basePrev + 2 * (d - 1)];
      let nv;
      if (vDown < n) {
        nv = vDown + 1;
        let yn = nv - d;
        while (nv < n && yn < m && a[nv] === b[yn]) {
          nv++;
          yn++;
        }
      } else {
        nv = DEAD;
      }
      hist[baseCur + 2 * d] = nv;
      if (nv !== DEAD && nv >= n && nv - d >= m) {
        dFound = d;
        kFound = d;
        vFound = nv;
      }
    }
  }
  if (dFound < 0) throw new Error('makefun-diff: the search ended without reaching both ends');

  // Walk the rows backwards from (dFound, kFound, vFound), choosing each
  // step's predecessor by the same rule the forward search used, so the
  // walk retraces the first path that reached both ends. Runs collect in
  // reverse, merging neighbours of one kind, then flip into order.
  const rev = [];
  let k = kFound;
  v = vFound;
  for (let d = dFound; d >= 1; d--) {
    const basePrev = (d - 1) * (d - 1);
    const vDown = k > -d ? hist[basePrev + k + d - 2] : DEAD;
    const vUp = k < d ? hist[basePrev + k + d] : DEAD;
    const canRemove = vDown < n;
    const canAdd = vUp - k <= m;
    const byDeletion = canRemove ? vDown : -2;
    const byInsertion = canAdd ? vUp - 1 : -2;
    let preV;
    let kind;
    if (byDeletion >= byInsertion) {
      preV = vDown + 1;
      kind = DELETE;
      k = k - 1;
    } else {
      preV = vUp;
      kind = INSERT;
      k = k + 1;
    }
    const snake = v - preV;
    if (snake > 0) {
      const L = rev.length;
      if (L > 0 && rev[L - 2] === KEEP) rev[L - 1] += snake;
      else rev.push(KEEP, snake);
    }
    const L = rev.length;
    if (L > 0 && rev[L - 2] === kind) rev[L - 1] += 1;
    else rev.push(kind, 1);
    v = kind === DELETE ? vDown : vUp;
  }
  if (v > 0) {
    const L = rev.length;
    if (L > 0 && rev[L - 2] === KEEP) rev[L - 1] += v;
    else rev.push(KEEP, v);
  }
  const runs = new Array(rev.length);
  for (let i = 0, j = rev.length - 2; j >= 0; i += 2, j -= 2) {
    runs[i] = rev[j];
    runs[i + 1] = rev[j + 1];
  }
  return runs;
}

// ---------------------------------------------------------------- the patch

/** A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function written(op, line) {
  return line.charCodeAt(line.length - 1) === 10 ? op + line : op + line + '\n%\n';
}

/** make.fun's own patch of input.old into input.new (the header). */
export function diffPatch(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const aStrs = tokenize(input.old);
  const bStrs = tokenize(input.new);
  const n = aStrs.length;
  const m = bStrs.length;

  // Intern both texts' lines to integer ids; every comparison below is
  // then an integer comparison, and the strings stay only for output.
  const intern = new Map();
  const a = new Int32Array(n);
  const b = new Int32Array(m);
  internLines(aStrs, intern, a);
  internLines(bStrs, intern, b);

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;
  const n2 = n - prefix - suffix;
  const m2 = m - prefix - suffix;

  const runs = [];
  if (prefix > 0) runs.push(KEEP, prefix);
  if (n2 === 0) {
    if (m2 > 0) runs.push(INSERT, m2);
  } else if (m2 === 0) {
    runs.push(DELETE, n2);
  } else {
    runs.push(...myersRuns(a.subarray(prefix, prefix + n2), b.subarray(prefix, prefix + m2)));
  }
  if (suffix > 0) runs.push(KEEP, suffix);

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (let i = 0; i < runs.length; i += 2) {
    const kind = runs[i];
    const count = runs[i + 1];
    if (kind === KEEP) {
      o += count;
      p += count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (kind === DELETE) {
      c.dels += count;
      o += count;
      deleted += count;
    } else {
      c.ins += count;
      p += count;
      inserted += count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written('=', aStrs[at]));
      for (let i = 0; i < c.dels; i++) out.push(written('-', aStrs[c.o + i]));
      for (let i = 0; i < c.ins; i++) out.push(written('+', bStrs[c.p + i]));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', aStrs[at]));
  }
  return out.join('');
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  return diffPatch(input);
}
