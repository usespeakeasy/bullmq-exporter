// Installs the pnpm binary that package.json's packageManager names, checked against the integrity
// pnpm-lock.yaml records for it, so no unchecked code or install script runs before
// `pnpm install --frozen-lockfile`. Run it from the repository root: node scripts/install-pnpm.mjs <bin-dir>
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, mkdtempSync, readFileSync } from "node:fs";
import console from "node:console";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

const [binDir] = process.argv.slice(2);
if (!binDir) throw new Error("usage: node scripts/install-pnpm.mjs <bin-dir>");

const { packageManager } = JSON.parse(readFileSync("package.json", "utf8"));
const version = /^pnpm@([^+]+)\+sha512\./.exec(packageManager ?? "")?.[1];
if (!version)
  throw new Error(
    `package.json's packageManager isn't a hashed pnpm pin: ${packageManager}`
  );

const musl = !process.report.getReport().header.glibcVersionRuntime;
const name = `@pnpm/exe.${process.platform}-${process.arch}${
  musl ? "-musl" : ""
}`;
const escaped = `${name}@${version}`.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
const expected = new RegExp(
  `^  '${escaped}':\\n    resolution: \\{integrity: (sha512-[^}]+)\\}`,
  "m"
).exec(readFileSync("pnpm-lock.yaml", "utf8"))?.[1];
if (!expected)
  throw new Error(`pnpm-lock.yaml records no integrity for ${name}@${version}`);

const dir = mkdtempSync(join(tmpdir(), "pnpm-"));
const file = execFileSync(
  "npm",
  [
    "pack",
    "--silent",
    "--min-release-age=7",
    "--pack-destination",
    dir,
    `${name}@${version}`,
  ],
  { encoding: "utf8" }
)
  .trim()
  .split("\n")
  .pop();
const tarball = join(dir, file);
const actual = `sha512-${createHash("sha512")
  .update(readFileSync(tarball))
  .digest("base64")}`;
if (actual !== expected)
  throw new Error(
    `${name}@${version} is ${actual}; pnpm-lock.yaml records ${expected}`
  );

execFileSync("tar", ["xzf", tarball, "-C", dir, "package/pnpm"]);
copyFileSync(join(dir, "package", "pnpm"), join(binDir, "pnpm"));
chmodSync(join(binDir, "pnpm"), 0o755);
console.log(`Installed ${name}@${version} (${actual}) to ${binDir}`);
