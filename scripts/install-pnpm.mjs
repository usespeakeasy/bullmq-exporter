// Installs the pnpm binary that mise.lock pins, checked against the sha256 it records for this
// platform, so no unchecked code runs before `pnpm install --frozen-lockfile`. The Dockerfile uses
// it, as does e2e/writer/Dockerfile; CI and local setups get pnpm from mise. Run it from the
// directory that holds mise.lock:
// node scripts/install-pnpm.mjs <bin-dir>
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { Buffer } from "node:buffer";
import console from "node:console";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

const [binDir] = process.argv.slice(2);
if (!binDir) throw new Error("usage: node scripts/install-pnpm.mjs <bin-dir>");

const lock = readFileSync("mise.lock", "utf8");
const pnpmEntry = /^\[\[tools\.pnpm\]\]\nversion = "([^"]+)"/m.exec(lock);
if (!pnpmEntry) throw new Error("mise.lock has no [[tools.pnpm]] entry");
const version = pnpmEntry[1];

const os = { darwin: "macos", linux: "linux" }[process.platform];
const musl =
  process.platform === "linux" &&
  !process.report.getReport().header.glibcVersionRuntime;
const platform = `${os}-${process.arch}${musl ? "-musl" : ""}`;
const section = new RegExp(
  `^\\[tools\\.pnpm\\."platforms\\.${platform}"\\]\\nchecksum = "sha256:([0-9a-f]{64})"\\nurl = "([^"]+\\.tar\\.gz)"`,
  "m"
).exec(lock);
if (!os || !section)
  throw new Error(`mise.lock has no pnpm ${version} tarball for ${platform}`);
const [, expected, url] = section;

const response = await globalThis.fetch(url);
if (!response.ok) throw new Error(`${url} answered ${response.status}`);
const body = Buffer.from(await response.arrayBuffer());
const actual = createHash("sha256").update(body).digest("hex");
if (actual !== expected)
  throw new Error(`${url} is sha256:${actual}; mise.lock records ${expected}`);

const dir = mkdtempSync(join(tmpdir(), "pnpm-"));
const tarball = join(dir, "pnpm.tar.gz");
writeFileSync(tarball, body);
execFileSync("tar", ["xzf", tarball, "-C", dir, "pnpm"]);
copyFileSync(join(dir, "pnpm"), join(binDir, "pnpm"));
chmodSync(join(binDir, "pnpm"), 0o755);
rmSync(dir, { recursive: true, force: true });
console.log(
  `Installed pnpm ${version} for ${platform} (sha256:${actual}) to ${binDir}`
);
