import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function walkAppFiles(dir, relBase = "") {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "tests" || entry.name === "node_modules") {
      continue;
    }
    const full = path.join(dir, entry.name);
    const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      files.push(...walkAppFiles(full, rel));
    } else if (
      /\.(html|css|js|webmanifest|woff2)$/.test(entry.name) &&
      entry.name !== "sw.js"
    ) {
      files.push(`./${rel}`);
    }
  }
  return files;
}

test("sw.js precache ASSETS includes all runtime modules and existing files", () => {
  const swSource = fs.readFileSync(path.join(rootDir, "sw.js"), "utf8");
  const match = swSource.match(/const ASSETS = \[([\s\S]*?)\];/);
  assert.ok(match, "ASSETS array not found in sw.js");

  const assets = [...match[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  assert.ok(assets.length > 0, "ASSETS array should not be empty");

  for (const asset of assets) {
    if (asset === "./") continue;
    const fullPath = path.join(rootDir, asset.replace(/^\.\//, ""));
    assert.ok(fs.existsSync(fullPath), `Precached asset missing on disk: ${asset}`);
  }

  const runtimeFiles = walkAppFiles(rootDir);
  for (const file of runtimeFiles) {
    assert.ok(assets.includes(file), `Runtime file missing from sw.js ASSETS: ${file}`);
  }
});
