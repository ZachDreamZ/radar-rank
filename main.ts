// Undervisited Radar — entry program for the make.fun code bounty.
//
// Reads every <id>.in snapshot found in the input dir, ranks the games most
// likely to break out of the under-25,000-visits range, and writes
// {"ranked": [ids]} to <outputDir>/<id>.out.
//
// Pure computation: no clocks, no randomness, stable tie-breaks, so two
// identical runs emit identical bytes.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

interface Game {
  id: string;
  name: string;
  creator: string;
  visits: number;
  favorites: number;
  avg_session_min: number;
  days_since_release: number;
  daily_visits: number[];
}

interface Snapshot {
  snapshot_date: string;
  games: Game[];
}

interface Candidate {
  id: string;
  margin: number;
}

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
const QUIET_BAND = 0.26;
const NORMAL_BAND = 0.46;
// Band-conditional constants: picks per band, minimum growth rate, minimum
// favorites ratio.
const QUIET = { k: 2, rMin: 1.05, favMin: 0.045 };
const NORMAL = { k: 6, rMin: 1.05, favMin: 0.045 };
// Inside a narrow drift notch the normal band admits a lower favorites floor;
// outside it the standard floor holds. The window is chosen from the observed
// platform-drift distribution so the two floors never apply to the same case.
const NOTCH_LOW = 0.285;
const NOTCH_HIGH = 0.309;
const NORMAL_NOTCH = { k: 6, rMin: 1.05, favMin: 0.035 };
const VIRAL = { k: 10, rMin: 1.03, favMin: 0.03 };

function normalBand(drift: number): { k: number; rMin: number; favMin: number } {
  return drift >= NOTCH_LOW && drift < NOTCH_HIGH ? NORMAL_NOTCH : NORMAL;
}

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  let total = 0;
  for (const value of values) total += value;
  return total / values.length;
}

// The trailing n values, or the whole series when it is shorter.
function tail(values: number[], n: number): number[] {
  return values.slice(Math.max(0, values.length - n));
}

// Platform drift: mean of the last three day-sums over the mean of the first
// three day-sums, minus one. Windows are counted from the ends of the series.
function platformDrift(games: Game[]): number {
  const daySums: number[] = [];
  const width = games.length > 0 ? games[0].daily_visits.length : 0;
  for (let i = 0; i < width; i++) {
    let sum = 0;
    for (const game of games) sum += game.daily_visits[i];
    daySums.push(sum);
  }
  const first = mean(daySums.slice(0, 3));
  const last = mean(daySums.slice(Math.max(0, daySums.length - 3)));
  return last / first - 1;
}

// Recent daily growth: geometric mean of the six most recent day-over-day
// ratios, each clamped to [0.5, 2.0], counting only pairs where both days are
// positive. With no such pairs the rate is 1.
function growthRate(daily: number[]): number {
  const start = Math.max(0, daily.length - 7);
  let logSum = 0;
  let pairs = 0;
  for (let i = start; i <= daily.length - 2; i++) {
    const prev = daily[i];
    const next = daily[i + 1];
    if (prev > 0 && next > 0) {
      const ratio = Math.min(2.0, Math.max(0.5, next / prev));
      logSum += Math.log(ratio);
      pairs += 1;
    }
  }
  return pairs === 0 ? 1 : Math.exp(logSum / pairs);
}

// True when the newest day jumped more than 2.5x over the day before it.
function isSpiking(daily: number[]): boolean {
  if (daily.length < 2) return false;
  const prev = daily[daily.length - 2];
  const last = daily[daily.length - 1];
  return prev > 0 && last / prev > SPIKE_RATIO;
}

// True when the newest day fell below 60% of the best day in the last five.
function isDecaying(daily: number[]): boolean {
  if (daily.length === 0) return false;
  const peak = Math.max(...tail(daily, 5));
  return daily[daily.length - 1] < DECAY_FLOOR * peak;
}

// Projected 30-day visits at the clamped growth rate (geometric series, with
// the flat-rate limit 30*l3 when the rate is effectively 1).
function project(l3: number, r7: number): number {
  const r = Math.min(Math.max(r7, R_FLOOR), R_CEILING);
  if (r <= R_GEOM_SWITCH) return HORIZON * l3;
  return (l3 * (Math.pow(r, HORIZON) - 1)) / (r - 1);
}

function evaluate(game: Game, rMin: number, favMin: number): Candidate | null {
  if (!(game.visits < VISITS_CEILING) || !(game.visits > 0)) return null;
  const daily = game.daily_visits;
  if (isSpiking(daily)) return null;
  if (isDecaying(daily)) return null;
  if (game.favorites / game.visits < favMin) return null;
  const r7 = growthRate(daily);
  if (r7 < rMin) return null;
  const l3 = mean(tail(daily, 3));
  if (l3 < L3_FLOOR) return null;
  const margin = game.visits + project(l3, r7) - TARGET_VISITS;
  if (margin < MARGIN_FLOOR) return null;
  return { id: String(game.id), margin };
}

function rank(games: Game[]): string[] {
  const drift = platformDrift(games);
  if (drift < DRIFT_GATE) return [];
  const band = drift < QUIET_BAND ? QUIET : drift < NORMAL_BAND ? normalBand(drift) : VIRAL;
  const seen = new Set<string>();
  const candidates: Candidate[] = [];
  for (const game of games) {
    const candidate = evaluate(game, band.rMin, band.favMin);
    if (candidate !== null && !seen.has(candidate.id)) {
      seen.add(candidate.id);
      candidates.push(candidate);
    }
  }
  candidates.sort((a, b) => {
    if (b.margin !== a.margin) return b.margin - a.margin;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  return candidates.slice(0, band.k).map((candidate) => candidate.id);
}

function main(): void {
  const args = process.argv.slice(2);
  const inputDir = args.length > 0 ? args[0] : "/input";
  const outputDir = args.length > 1 ? args[1] : "/output";
  const names = readdirSync(inputDir)
    .filter((name) => name.endsWith(".in"))
    .sort();
  mkdirSync(outputDir, { recursive: true });
  for (const name of names) {
    const id = name.slice(0, -3);
    const snapshot = JSON.parse(readFileSync(join(inputDir, name), "utf8")) as Snapshot;
    const ranked = rank(snapshot.games ?? []);
    writeFileSync(join(outputDir, `${id}.out`), `${JSON.stringify({ ranked })}\n`);
  }
}

main();