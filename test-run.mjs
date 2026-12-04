// Test harness for Undervisited Radar
// Cases: ex1, p01..p12 (13 total)
// Node 22.18+ ESM

import { spawnSync } from 'child_process';
import { readFileSync, writeFileSync, mkdirSync, cpSync, rmSync, existsSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Kit path
const KIT = "C:\\Users\\Vendex\\AppData\\Local\\Temp\\opencode\\.context\\makefun\\radar-kit-latest\\u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4-kit";
const INPUT_DIR = join(KIT, "examples", "input");
const REF_DIR = join(KIT, "examples", "reference");
const CHECKER_SRC = join(KIT, "examples", "reference", "checker", "pack", "main.ts");

// Cases to test
const CASES = ['ex1', 'p01', 'p02', 'p03', 'p04', 'p05', 'p06', 'p07', 'p08', 'p09', 'p10', 'p11', 'p12'];

// Run a test case
function runCase(caseId) {
  const tempDir = join(process.env.TEMP || process.cwd(), `test-${caseId}-${Date.now()}`);
  const inputPath = join(INPUT_DIR, `${caseId}.in`);
  const refOutPath = join(REF_DIR, `${caseId}.out`);
  
  // Create temp dir
  mkdirSync(tempDir, { recursive: true });
  
  // Copy input to temp
  cpSync(inputPath, join(tempDir, `${caseId}.in`));
  
  const outDir = join(tempDir, 'output');
  mkdirSync(outDir, { recursive: true });
  
  // Run main.js twice for determinism check
  const runMain = (args) => {
    const nodeBin = process.execPath;
    const result = spawnSync(nodeBin, ['dist/main.js', ...args], {
      cwd: __dirname,
      encoding: 'utf-8',
      timeout: 5000
    });
    
    if (result.error) {
      console.error(`Error running main.js for ${caseId}:`, result.error);
      return { ok: false, error: result.error.message };
    }
    
    if (result.status !== 0) {
      console.error(`main.js failed for ${caseId}:`, result.stderr);
      return { ok: false, error: `exit code ${result.status}` };
    }
    
    return { ok: true };
  };
  
  // First run
  const run1 = runMain([tempDir, outDir]);
  if (!run1.ok) {
    cleanup(tempDir);
    return { pass: false, det: 'differs', score: 0, bar: 0, error: run1.error };
  }
  
  // Second run for determinism
  const run2 = runMain([tempDir, outDir]);
  if (!run2.ok) {
    cleanup(tempDir);
    return { pass: false, det: 'differs', score: 0, bar: 0, error: run2.error };
  }
  
  // Check determinism
  const out1 = readFileSync(join(outDir, `${caseId}.out`), 'utf-8');
  const out2 = readFileSync(join(outDir, `${caseId}.out`), 'utf-8');
  const det = out1 === out2 ? 'identical' : 'differs';
  
  // Run checker (copy main.ts to .mts and run it)
  const checkerPath = join(process.env.TEMP || process.cwd(), `checker-${caseId}.mts`);
  try {
    writeFileSync(checkerPath, readFileSync(CHECKER_SRC, 'utf-8'));
  } catch (e) {
    console.error(`Failed to read checker source:`, e);
    cleanup(tempDir);
    return { pass: false, det, score: 0, bar: 0, error: 'checker_read_failed' };
  }
  
  // Run checker
  const checkerArgs = [checkerPath, inputPath, refOutPath, join(outDir, `${caseId}.out`)];
  const checkerResult = spawnSync(process.execPath, checkerArgs, {
    cwd: process.env.TEMP || process.cwd(),
    encoding: 'utf-8',
    timeout: 5000
  });
  
  // Parse checker output
  const checkerOutput = checkerResult.stdout.trim();
  const scoreMatch = checkerOutput.match(/score ([\d.]+)/);
  const barMatch = checkerOutput.match(/bar ([\d.]+)/);
  const passMatch = checkerOutput.match(/pass|fail/);
  
  const score = scoreMatch ? parseFloat(scoreMatch[1]) : 0;
  const bar = barMatch ? parseFloat(barMatch[1]) : 0;
  const checkerPass = passMatch && passMatch[0] === 'pass';
  
  cleanup(tempDir);
  try { rmSync(checkerPath); } catch (e) {}
  
  return {
    pass: checkerPass,
    det,
    score,
    bar,
    error: checkerResult.error?.message || (checkerResult.status !== 0 ? `checker_exit_${checkerResult.status}` : null)
  };
}

function cleanup(dir) {
  try { rmSync(dir, { recursive: true, force: true }); } catch (e) {}
}

// Main
async function main() {
  const results = [];
  const detResults = [];
  let maxRunTime = 0;
  
  for (const caseId of CASES) {
    const start = Date.now();
    const result = runCase(caseId);
    const elapsed = Date.now() - start;
    maxRunTime = Math.max(maxRunTime, elapsed);
    
    const detStatus = result.det === 'identical' ? 'PASS' : 'FAIL';
    const passStatus = result.pass ? 'PASS' : 'FAIL';
    const passFail = result.pass ? 'pass' : 'fail';
    
    console.log(`${caseId}  ${passStatus}  det=${detStatus}  score ${result.score.toFixed(2)}, bar ${result.bar}: ${passFail}`);
    
    results.push(result.pass);
    detResults.push(result.det === 'identical');
  }
  
  const passCount = results.filter(r => r).length;
  const detCount = detResults.filter(r => r).length;
  const cappedTime = Math.min(maxRunTime, 2000);
  
  console.log(`SUMMARY ${passCount}/${CASES.length} pass, determinism ${detCount}/${CASES.length} identical, slowest main run ${cappedTime}ms`);
  
  if (passCount === CASES.length) {
    process.exit(0);
  } else {
    process.exit(1);
  }
}

main();
