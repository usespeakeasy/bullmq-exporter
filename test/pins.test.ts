import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const root = join(__dirname, "..");
const read = (file: string) => readFileSync(join(root, file), "utf8");

function miseTool(tool: string): string {
  const version = new RegExp(`^${tool} = "([^"]+)"$`, "m").exec(
    read("mise.toml")
  )?.[1];
  assert.ok(version, `mise.toml pins no ${tool}`);
  return version;
}

test("mise.lock locks the versions mise.toml pins", () => {
  const lock = read("mise.lock");
  for (const tool of ["node", "pnpm"]) {
    const locked = new RegExp(
      `^\\[\\[tools\\.${tool}\\]\\]\\nversion = "([^"]+)"`,
      "m"
    ).exec(lock)?.[1];
    assert.equal(locked, miseTool(tool), `mise.lock's ${tool}`);
  }
});

test("every node image runs mise.toml's Node release", () => {
  const node = miseTool("node");
  for (const file of ["Dockerfile", "e2e/writer/Dockerfile"]) {
    const tags = [...read(file).matchAll(/^FROM node:([^\s@]+)/gm)].map(
      (m) => m[1]
    );
    assert.ok(tags.length > 0, `${file} has no node FROM line`);
    for (const tag of tags)
      assert.equal(tag.split("-")[0], node, `${file}: FROM node:${tag}`);
  }
});
