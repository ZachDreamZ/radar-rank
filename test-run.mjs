// Local harness for Undervisited Radar.
//
// Per case (ex1, p01..p12): copy the kit input into a fresh temp dir, run
// `node main.ts <in> <out>` twice, byte-diff the two outputs (determinism),
// then run the kit checker on the FIRST output against the reference. The
// checker exits 0 = pass. Prints one line per case, cleans up, and exits 0
// only when every case passes, every determinism check is identical, and the
// slowest main run stays under the 2000ms cap.
//
// The kit is read from kit-stage/ — a byte copy extracted from the bounty
// kit tarball into this workspace, because the .context kit path flaps in and
// out of existence between sessions.
//
// Node 26 quirk: the checker pack's main.ts uses ESM import syntax, but Node
// 26 runs plain .ts as CommonJS (measured: SyntaxError on import). So copy
// the checker byte-identically to a .mts file in the OS tmpdir and run the
// .mts copy, which forces ESM.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const KIT = path.join(HERE, "kit-stage");
const CASES = [
  "ex1", "p01", "p02", "p03", "p04", "p05", "p06",
  "p07", "p08", "p09", "p10", "p11", "p12",
];
const TIME_CAP_MS = 2000;
const SCORE_LINE = /score ([0-9.]+), bar ([0-9.]+): (pass|fail)/;

// One `node main.ts <in> <out>` run, timed.
function runMain(inDir, outDir) {
  const t0 = process.hrtime.bigint();
  const r = spawnSync(process.execPath, ["main.ts", inDir, outDir], {
    cwd: HERE,
    encoding: "utf8",
  });
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  return { code: r.status, ms };
}

// Run the kit checker on one output. Byte-identical copy to a .mts in the OS
// tmpdir (Node 26 runs plain .ts as CJS; the checker needs ESM), run it, then
// remove the copy. Returns the parsed score line, or n/a on a checker fault.
function runChecker(id, inPath, refPath, outFile) {
  const checker = path.join(
    os.tmpdir(),
    `radar-checker-${id}-${process.pid}.mts`
  );
  fs.copyFileSync(
    path.join(KIT, "examples", "reference", "checker", "pack", "main.ts"),
    checker
  );
  try {
    const ck = spawnSync(
      process.execPath,
      [checker, inPath, refPath, outFile],
      { encoding: "utf8" }
    );
    const m = SCORE_LINE.exec(ck.stdout ?? "");
    return {
      pass: ck.status === 0,
      score: m ? m[1] : "n/a",
      bar: m ? m[2] : "n/a",
      verdict: m ? m[3] : "fail",
    };
  } finally {
    fs.rmSync(checker, { force: true });
  }
}

// Run one case end to end; returns the spec line plus pass/det/ms flags.
function runCase(id) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `radar-${id}-`));
  try {
    const inDir = path.join(root, "in");
    fs.mkdirSync(inDir, { recursive: true });
    fs.copyFileSync(
      path.join(KIT, "examples", "input", `${id}.in`),
      path.join(inDir, `${id}.in`)
    );
    const outA = path.join(root, "out-a");
    const outB = path.join(root, "out-b");
    const a = runMain(inDir, outA);
    const b = runMain(inDir, outB);
    const fileA = path.join(outA, `${id}.out`);
    const fileB = path.join(outB, `${id}.out`);

    let det = "differs";
    try {
      det = fs.readFileSync(fileA).equals(fs.readFileSync(fileB))
        ? "identical"
        : "differs";
    } catch {
      det = "differs"; // a missing output on either side is not identical
    }

    const ck = runChecker(
      id,
      path.join(inDir, `${id}.in`),
      path.join(KIT, "examples", "reference", `${id}.out`),
      fileA
    );
    const { pass, score, bar, verdict } = ck;
    const line =
      `${id}  ${pass ? "PASS" : "FAIL"}  det=${det}  ` +
      `score ${score}, bar ${bar}: ${verdict}`;
    return { line, pass, det, ms: Math.max(a.ms, b.ms) };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

let passes = 0;
let identical = 0;
let slowest = 0;
const lines = [];
for (const id of CASES) {
  const r = runCase(id);
  lines.push(r.line);
  if (r.pass) passes += 1;
  if (r.det === "identical") identical += 1;
  slowest = Math.max(slowest, r.ms);
}
console.log(lines.join("\n"));
const ok =
  passes === CASES.length &&
  identical === CASES.length &&
  slowest <= TIME_CAP_MS;
console.log(
  `SUMMARY ${passes}/${CASES.length} pass, ` +
    `determinism ${identical}/${CASES.length} identical, ` +
    `slowest main run ${Math.round(slowest)}ms (cap ${TIME_CAP_MS}ms)`
);
process.exit(ok ? 0 : 1);
