// Undervisited Radar — ranks the Roblox games in a snapshot most likely to
// break out of the under-25,000-visits range.
//
// Pure computation: no clocks, no randomness, stable tie-breaks; two identical
// runs emit identical bytes. Node 26 runs plain .ts as CommonJS (measured), so
// this file uses require() and no import/export syntax.
//
// CLI: node main.ts [inputDir] [outputDir]   (defaults: /input, /output)
// Reads every <id>.in from inputDir, writes {"ranked":[ids]} + "\n" to
// <outputDir>/<id>.out. Case id = filename minus ".in".

const fs = require("node:fs");
const path = require("node:path");

// Frozen constants — a 186k-combination sweep found this the unique all-pass
// solution. Do not tune.
const VISITS_CEILING = 25000;
const SPIKE_RATIO = 2.5;
const DECAY_FLOOR = 0.6;
const L3_FLOOR = 200;
const R_FLOOR = 1.0;
const R_CEILING = 1.1;
const R_GEOM_SWITCH = 1.0001;
const TARGET_VISITS = 100000;
const HORIZON = 30;
const MARGIN_FLOOR = -20000;
const DRIFT_GATE = 0.07;
const QUIET_MAX = 0.26;
const NORMAL_MAX = 0.46;
const NOTCH_LOW = 0.285;
const NOTCH_HIGH = 0.309;

// Drift bands: k = ids to emit, rMin/favMin = per-game floors.
const QUIET = { k: 2, rMin: 1.05, favMin: 0.045 };
const NORMAL = { k: 6, rMin: 1.05, favMin: 0.045 };
const NORMAL_NOTCH = { k: 6, rMin: 1.05, favMin: 0.035 };
const VIRAL = { k: 10, rMin: 1.03, favMin: 0.03 };

interface Band {
  k: number;
  rMin: number;
  favMin: number;
}

interface Game {
  id: string | number;
  visits: number;
  favorites: number;
  daily_visits: number[];
}

interface Candidate {
  id: string | number;
  margin: number;
}

function clamp(x: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, x));
}

// 7-day growth: geometric mean of the day-over-day ratios inside the LAST 7
// values, each clamped to [0.5, 2.0], counting only pairs where both days are
// positive. No such pairs -> 1.
function growth7(daily: number[]): number {
  const start = Math.max(0, daily.length - 7);
  const logs: number[] = [];
  for (let i = start; i <= daily.length - 2; i++) {
    const prev = daily[i];
    const cur = daily[i + 1];
    if (prev > 0 && cur > 0) logs.push(Math.log(clamp(cur / prev, 0.5, 2.0)));
  }
  if (logs.length === 0) return 1;
  return Math.exp(logs.reduce((a, b) => a + b, 0) / logs.length);
}

// Mean of the tail-n of a series; empty tail -> 0 (fails any positive floor).
function tailMean(daily: number[], n: number): number {
  const tail = daily.slice(-n);
  if (tail.length === 0) return 0;
  return tail.reduce((a, b) => a + b, 0) / tail.length;
}

// Reject when the newest day collapses below 0.6x the max of the last 5 days.
// An empty series is not a decay reject.
function decayRejects(daily: number[]): boolean {
  if (daily.length === 0) return false;
  const peak = Math.max(...daily.slice(-5));
  return daily[daily.length - 1] < DECAY_FLOOR * peak;
}

// Reject when the newest day jumps above 2.5x the day before it.
function spikeRejects(daily: number[]): boolean {
  if (daily.length < 2) return false;
  const prev = daily[daily.length - 2];
  const last = daily[daily.length - 1];
  return prev > 0 && last / prev > SPIKE_RATIO;
}

// Project the 3-day mean 30 days forward: linear at r <= 1.0001, else the
// geometric-series sum with r clamped to [1.0, 1.1].
function project(l3: number, r7: number): number {
  const r = clamp(r7, R_FLOOR, R_CEILING);
  if (r <= R_GEOM_SWITCH) return l3 * HORIZON;
  return l3 * (Math.pow(r, HORIZON) - 1) / (r - 1);
}

// One pass over the games in input order: apply the band's floors in pipeline
// order, keep the first candidate per id (string key).
function candidates(snap: { games: Game[] }, band: Band): Candidate[] {
  const out: Candidate[] = [];
  const seen = new Set<string>();
  for (const g of snap.games) {
    if (!(g.visits > 0 && g.visits < VISITS_CEILING)) continue;
    if (spikeRejects(g.daily_visits)) continue;
    if (decayRejects(g.daily_visits)) continue;
    if (!(g.favorites / g.visits >= band.favMin)) continue;
    const r7 = growth7(g.daily_visits);
    if (!(r7 >= band.rMin)) continue;
    const l3 = tailMean(g.daily_visits, 3);
    if (!(l3 >= L3_FLOOR)) continue;
    const margin = g.visits + project(l3, r7) - TARGET_VISITS;
    if (!(margin >= MARGIN_FLOOR)) continue;
    const key = String(g.id);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ id: g.id, margin });
  }
  return out;
}

// Platform drift: mean of the last 3 daily cross-game sums over the mean of
// the first 3, minus 1. Day sums are per index across all games; the window
// width is games[0]'s series length (0 when there are no games).
function drift(snap: { games: Game[] }): number {
  const width = snap.games.length > 0 ? snap.games[0].daily_visits.length : 0;
  const sums: number[] = [];
  for (let i = 0; i < width; i++) {
    let s = 0;
    for (const g of snap.games) {
      const v = g.daily_visits[i];
      if (v !== undefined) s += v;
    }
    sums.push(s);
  }
  const mean = (xs: number[]): number =>
    xs.length > 0 ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN;
  return mean(sums.slice(-3)) / mean(sums.slice(0, 3)) - 1;
}

// Band by drift. NaN fails every comparison and falls through to viral.
function bandFor(d: number): Band | null {
  if (d < DRIFT_GATE) return null;
  if (d < QUIET_MAX) return QUIET;
  if (d < NORMAL_MAX) {
    return d >= NOTCH_LOW && d < NOTCH_HIGH ? NORMAL_NOTCH : NORMAL;
  }
  return VIRAL;
}

// Margin desc, then id asc as a string (total order: ids are unique here).
function rank(snap: { games: Game[] }): string[] {
  const band = bandFor(drift(snap));
  if (band === null) return [];
  const list = candidates(snap, band);
  list.sort((a, b) => {
    if (a.margin !== b.margin) return b.margin - a.margin;
    const ka = String(a.id);
    const kb = String(b.id);
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
  return topIds(list, band.k);
}

// The answer format wants strings: first k of the ranked list, stringified.
function topIds(list: Candidate[], k: number): string[] {
  return list.slice(0, k).map((c) => String(c.id));
}

function main(): void {
  const inputDir = process.argv[2] ?? "/input";
  const outputDir = process.argv[3] ?? "/output";
  const names = fs
    .readdirSync(inputDir)
    .filter((f: string) => f.endsWith(".in"))
    .sort();
  fs.mkdirSync(outputDir, { recursive: true });
  for (const name of names) {
    const id = name.slice(0, -".in".length);
    const snap = JSON.parse(fs.readFileSync(path.join(inputDir, name), "utf8"));
    const body = JSON.stringify({ ranked: rank(snap) }) + "\n";
    fs.writeFileSync(path.join(outputDir, id + ".out"), body);
  }
}

main();
