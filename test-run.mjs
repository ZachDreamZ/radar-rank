// Local test harness for the Undervisited Radar entry.
//
// For every case (ex1, p01..p12):
//   1. copy the kit input into a fresh temp dir,
//   2. run `node main.ts <in> <out>` twice and diff the two outputs
//      byte-for-byte (determinism),
//   3. run the kit checker on the first output against the reference,
//   4. print one PASS/FAIL line and clean the temp dir up.
// A case passes only when all three gates hold: both main runs exit 0, the
// outputs are identical, and the checker exits 0. Exits 0 only when every
// case passes.
//
// Node 26 quirk: a .ts file with ESM syntax under a package.json without
// "type" is loaded through the CJS loader and the ESM-syntax retry fails,
// so the kit checker runs from a byte-identical .mts copy (.mts is always
// ESM). Same checker code, same arguments, same exit codes.
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL(".", import.meta.url));
const KIT =
  "C:\\Users\\Vendex\\AppData\\Local\\Temp\\opencode\\.context\\makefun\\" +
  "u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4-kit\\" +
  "u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4-kit";
const CHECKER = join(KIT, "examples", "reference", "checker", "pack", "main.ts");
const CASES = [
  "ex1",
  "p01",
  "p02",
  "p03",
  "p04",
  "p05",
  "p06",
  "p07",
  "p08",
  "p09",
  "p10",
  "p11",
  "p12",
];

// Byte-identical, ESM-forced copy of the kit checker for this node version.
const checkerScript = join(tmpdir(), `bot-radar-checker-${process.pid}.mts`);
copyFileSync(CHECKER, checkerScript);

function runNode(script, args) {
  return spawnSync(process.execPath, [script, ...args], {
    encoding: "utf8",
    timeout: 30000,
  });
}

let seq = 0;

// Runs one case end to end and returns its result row. `slowestMs` is the
// slower of the two main runs; the summary reports the worst across cases.
function runCase(id) {
  seq += 1;
  const kitIn = join(KIT, "examples", "input", `${id}.in`);
  const kitRef = join(KIT, "examples", "reference", `${id}.out`);
  const work = join(tmpdir(), `bot-radar-${id}-${seq}-${process.pid}`);
  const inDir = join(work, "in");
  const outA = join(work, "out-a");
  const outB = join(work, "out-b");
  mkdirSync(inDir, { recursive: true });
  mkdirSync(outA, { recursive: true });
  mkdirSync(outB, { recursive: true });
  cpSync(kitIn, join(inDir, `${id}.in`));

  const mainScript = join(repoRoot, "main.ts");
  const t0 = performance.now();
  const runA = runNode(mainScript, [inDir, outA]);
  const elapsedA = performance.now() - t0;
  const t1 = performance.now();
  const runB = runNode(mainScript, [inDir, outB]);
  const elapsedB = performance.now() - t1;

  // Determinism gate: two identical runs must emit identical bytes.
  const fileA = join(outA, `${id}.out`);
  const fileB = join(outB, `${id}.out`);
  let deterministic = false;
  let determinismNote = "missing output";
  if (existsSync(fileA) && existsSync(fileB)) {
    const bytesA = readFileSync(fileA);
    const bytesB = readFileSync(fileB);
    deterministic = bytesA.equals(bytesB);
    determinismNote = deterministic ? "identical" : "differ";
  }

  const check = runNode(checkerScript, [kitIn, kitRef, fileA]);
  const checkerLine =
    (check.stdout || "").trim() ||
    (check.stderr || "").trim() ||
    `exit ${check.status}`;
  const pass =
    runA.status === 0 &&
    runB.status === 0 &&
    deterministic &&
    check.status === 0;
  rmSync(work, { recursive: true, force: true });
  return {
    id,
    pass,
    determinismNote,
    checkerLine,
    slowestMs: Math.max(elapsedA, elapsedB),
  };
}

const results = CASES.map((id) => runCase(id));
rmSync(checkerScript, { force: true });

let failures = 0;
for (const row of results) {
  if (!row.pass) failures += 1;
  console.log(
    `${row.id.padEnd(4)} ${row.pass ? "PASS" : "FAIL"}  det=${row.determinismNote}  ${row.checkerLine}`,
  );
}
const detOk = results.filter((row) => row.determinismNote === "identical").length;
const slowestMainMs = Math.max(0, ...results.map((row) => row.slowestMs));
console.log(
  `SUMMARY ${results.length - failures}/${results.length} pass, determinism ${detOk}/${results.length} identical, slowest main run ${Math.round(slowestMainMs)}ms (cap 2000ms)`,
);
process.exit(failures === 0 ? 0 : 1);
