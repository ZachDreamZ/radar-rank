// Undervisited Radar — ranks Roblox games most likely to break out of under-25k visits
// Pure computation: no clocks, no randomness, stable tie-breaks, deterministic
// Node 22.18+, TypeScript

import { readFileSync, writeFileSync, mkdirSync } from 'fs';
import { join } from 'path';

// Frozen Constants (from spec)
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

// Band configurations
const QUIET = { k: 2, rMin: 1.05, favMin: 0.045 };
const NORMAL = { k: 6, rMin: 1.05, favMin: 0.045 };
const NORMAL_NOTCH = { k: 6, rMin: 1.05, favMin: 0.035 };
const VIRAL = { k: 10, rMin: 1.03, favMin: 0.03 };

// Input shape
interface Game {
  id: string | number;
  name?: string;
  creator?: string;
  visits: number;
  favorites: number;
  avg_session_min: number;
  days_since_release: number;
  daily_visits: number[];
}

interface Input {
  snapshot_date: string;
  games: Game[];
}

interface Output {
  ranked: string[];
}

// Pipeline filters
function passesPopulationFilter(game: Game): boolean {
  const visits = Number(game.visits);
  return visits > 0 && visits < VISITS_CEILING;
}

function passesSpikeReject(game: Game): boolean {
  const series = game.daily_visits;
  if (series.length < 2) return true; // Not enough data to reject
  
  const last = series[series.length - 1];
  const prev = series[series.length - 2];
  
  if (prev <= 0) return true; // Can't calculate ratio if previous is 0 or negative
  const ratio = last / prev;
  
  return ratio <= SPIKE_RATIO;
}

function passesDecayReject(game: Game): boolean {
  const series = game.daily_visits;
  if (series.length === 0) return false; // Empty series -> reject
  if (series.length < 5) {
    // If we have fewer than 5 days, use what we have
    const maxVal = Math.max(...series);
    const last = series[series.length - 1];
    return last >= DECAY_FLOOR * maxVal;
  }
  
  // Last 5 days
  const tail5 = series.slice(-5);
  const maxVal = Math.max(...tail5);
  const last = series[series.length - 1];
  
  return last >= DECAY_FLOOR * maxVal;
}

function calculateGeometricMean(series: number[], startIdx: number, endIdx: number): number {
  // Calculate geometric mean of day-over-day ratios
  const ratios: number[] = [];
  
  for (let i = startIdx; i < endIdx; i++) {
    const curr = series[i];
    const next = series[i + 1];
    
    if (curr > 0 && next > 0) {
      const ratio = next / curr;
      // Clamp ratio to [0.5, 2.0]
      const clamped = Math.max(0.5, Math.min(2.0, ratio));
      ratios.push(clamped);
    }
  }
  
  if (ratios.length === 0) return 1.0; // No valid pairs
  
  // Geometric mean = nth root of product
  const sumLogs = ratios.reduce((sum, r) => sum + Math.log(r), 0);
  return Math.exp(sumLogs / ratios.length);
}

function passesGrowthFloor(game: Game, rMin: number): boolean {
  const series = game.daily_visits;
  if (series.length < 7) {
    // Not enough data for 7-day growth
    return false;
  }
  
  // Use last 7 values
  const start = Math.max(0, series.length - 7);
  // Calculate ratios from start to len-2
  const ratios: number[] = [];
  
  for (let i = start; i < series.length - 1; i++) {
    const curr = series[i];
    const next = series[i + 1];
    
    if (curr > 0 && next > 0) {
      const ratio = next / curr;
      // Clamp ratio to [0.5, 2.0]
      const clamped = Math.max(0.5, Math.min(2.0, ratio));
      ratios.push(clamped);
    }
  }
  
  if (ratios.length === 0) {
    return 1.0 >= rMin;
  }
  
  // Geometric mean of ratios
  const sumLogs = ratios.reduce((sum, r) => sum + Math.log(r), 0);
  const r7 = Math.exp(sumLogs / ratios.length);
  
  return r7 >= rMin;
}

function passesThreeDayMeanFloor(game: Game): boolean {
  const series = game.daily_visits;
  if (series.length < 3) return false;
  
  const tail3 = series.slice(-3);
  const mean = tail3.reduce((a, b) => a + b, 0) / 3;
  
  return mean >= L3_FLOOR;
}

function calculateProject(l3: number, r: number): number {
  // project(l3, r) = l3*30 when r <= 1.0001 else l3*(r^30 - 1)/(r - 1)
  const rClamped = Math.max(R_FLOOR, Math.min(R_CEILING, r));
  
  if (rClamped <= R_GEOM_SWITCH) {
    return l3 * HORIZON;
  }
  
  return l3 * ((Math.pow(rClamped, HORIZON) - 1) / (rClamped - 1));
}

function calculateMargin(game: Game, r7: number): number {
  const series = game.daily_visits;
  if (series.length < 3) return -Infinity;
  
  const tail3 = series.slice(-3);
  const l3 = tail3.reduce((a, b) => a + b, 0) / 3;
  
  const projected = calculateProject(l3, r7);
  const margin = Number(game.visits) + projected - TARGET_VISITS;
  
  return margin;
}

function calculateDrift(games: Game[]): number {
  if (games.length === 0) return 0;
  
  // Find the daily_visits length of the first game
  const len = games[0].daily_visits.length;
  if (len === 0) return 0;
  
  // Compute day sums across all games
  const daySums: number[] = new Array(len).fill(0);
  
  for (const game of games) {
    for (let i = 0; i < len; i++) {
      daySums[i] += game.daily_visits[i];
    }
  }
  
  // Mean of first 3 days
  const first3Mean = daySums.slice(0, 3).reduce((a, b) => a + b, 0) / 3;
  // Mean of last 3 days
  const last3Mean = daySums.slice(-3).reduce((a, b) => a + b, 0) / 3;
  
  if (first3Mean === 0) return 0;
  
  return last3Mean / first3Mean - 1;
}

function selectBand(drift: number) {
  // NaN drift falls through every comparison to viral
  if (isNaN(drift)) return VIRAL;
  
  if (drift < DRIFT_GATE) return null;
  if (drift < QUIET_MAX) return QUIET;
  if (drift < NORMAL_MAX) {
    if (drift >= NOTCH_LOW && drift < NOTCH_HIGH) return NORMAL_NOTCH;
    return NORMAL;
  }
  return VIRAL;
}

function processGames(input: Input): Output {
  const { games } = input;
  
  // Calculate drift across all games
  const drift = calculateDrift(games);
  const band = selectBand(drift);
  
  if (!band) {
    return { ranked: [] };
  }
  
  // Filter candidates
  const candidates: { game: Game; margin: number; r7: number }[] = [];
  const seenIds = new Set<string>();
  
  for (const game of games) {
    // Check population filter
    if (!passesPopulationFilter(game)) continue;
    
    // Check spike reject
    if (!passesSpikeReject(game)) continue;
    
    // Check decay reject
    if (!passesDecayReject(game)) continue;
    
    // Check favorites floor
    const favRatio = Number(game.favorites) / Number(game.visits);
    if (favRatio < band.favMin) continue;
    
    // Calculate r7 for growth check and margin
    const r7 = calculateR7(game);
    
    // Check growth floor
    if (r7 < band.rMin) continue;
    
    // Check 3-day mean floor
    if (!passesThreeDayMeanFloor(game)) continue;
    
    // Calculate margin
    const margin = calculateMargin(game, r7);
    if (margin < MARGIN_FLOOR) continue;
    
    // Handle duplicate IDs - keep first only
    const id = String(game.id);
    if (seenIds.has(id)) continue;
    seenIds.add(id);
    
    candidates.push({ game, margin, r7 });
  }
  
  // Sort by margin descending, tie-break by id ascending
  candidates.sort((a, b) => {
    if (b.margin !== a.margin) {
      return b.margin - a.margin;
    }
    return String(a.game.id).localeCompare(String(b.game.id));
  });
  
  // Take top-k (but at most 10 total)
  const ranked = candidates.slice(0, band.k).map(c => String(c.game.id));
  
  return { ranked };
}

// Calculate r7 helper function
function calculateR7(game: Game): number {
  const series = game.daily_visits;
  if (series.length < 7) {
    return 1.0;
  }
  
  // Use last 7 values
  const start = Math.max(0, series.length - 7);
  
  const ratios: number[] = [];
  
  for (let i = start; i < series.length - 1; i++) {
    const curr = series[i];
    const next = series[i + 1];
    
    if (curr > 0 && next > 0) {
      const ratio = next / curr;
      // Clamp ratio to [0.5, 2.0]
      const clamped = Math.max(0.5, Math.min(2.0, ratio));
      ratios.push(clamped);
    }
  }
  
  if (ratios.length === 0) return 1.0;
  
  // Geometric mean
  const sumLogs = ratios.reduce((sum, r) => sum + Math.log(r), 0);
  return Math.exp(sumLogs / ratios.length);
}

// Debug helper - export for testing
export { calculateR7 };

// Main execution
function main() {
  const inputDir = process.argv[2] || '/input';
  const outputDir = process.argv[3] || '/output';
  
  // Ensure output directory exists
  mkdirSync(outputDir, { recursive: true });
  
  // Read all .in files
  const files = processFiles(inputDir);
  
  for (const file of files) {
    const inputPath = join(inputDir, file);
    const outputPath = join(outputDir, file.replace('.in', '.out'));
    
    // Read and parse input
    const content = readFileSync(inputPath, 'utf-8');
    const input: Input = JSON.parse(content);
    
    // Process
    const result = processGames(input);
    
    // Write output
    writeFileSync(outputPath, JSON.stringify(result) + '\n');
  }
}

// Helper to list .in files
function processFiles(dir: string): string[] {
  try {
    const fs = require('fs') as typeof import('fs');
    return fs.readdirSync(dir).filter((f: string) => f.endsWith('.in'));
  } catch {
    return [];
  }
}

main();
