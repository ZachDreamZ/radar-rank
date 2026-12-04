// Local test harness for the Undervisited Radar entry.
//
// For every case (ex1, p01..p12): copy the kit input into a temp dir, run
// `node main.ts <in> <out>` twice, diff the two outputs byte-for-byte
// (determinism), then run the kit checker on the first output. Prints a
// pass/fail line per case plus a summary; exits 0 only when all pass.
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

let seq = 0;
function runNode(script, args) {
  return spawnSync(process.execPath, [script, ...args], {
    encoding: "utf8",
    timeout: 30000,
  });
}

const results = [];
let slowestMainMs = 0;
for (const id of CASES) {
  const kitIn = join(KIT, "examples", "input", `${id}.in`);
  const kitRef = join(KIT, "examples", "reference", `${id}.out`);
  seq += 1;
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
  slowestMainMs = Math.max(slowestMainMs, elapsedA, elapsedB);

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
  results.push({ id, pass, determinismNote, checkerLine });
  rmSync(work, { recursive: true, force: true });
}
rmSync(checkerScript, { force: true });

let failures = 0;
for (const row of results) {
  if (!row.pass) failures += 1;
  console.log(
    `${row.id.padEnd(4)} ${row.pass ? "PASS" : "FAIL"}  det=${row.determinismNote}  ${row.checkerLine}`,
  );
}
const detOk = results.filter((row) => row.determinismNote === "identical").length;
console.log(
  `SUMMARY ${results.length - failures}/${results.length} pass, determinism ${detOk}/${results.length} identical, slowest main run ${Math.round(slowestMainMs)}ms (cap 2000ms)`,
);
process.exit(failures === 0 ? 0 : 1);