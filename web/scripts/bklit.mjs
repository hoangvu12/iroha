// Bklit UI (https://bklit.com) is a shadcn registry served at https://bklit.com/r/<name>.json.
// This copies the chart items Iroha uses, with every registry dependency, into src/ui/charts/bklit/,
// keeping the registry's own paths, then reapplies Iroha's changes from scripts/bklit-local.patch.
// Run from web/: node scripts/bklit.mjs  (add --no-patch to see Bklit's files as published)
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ITEMS = ["bar-chart", "line-chart", "scatter-chart"];
const REGISTRY = "https://bklit.com/r";
const web = join(dirname(fileURLToPath(import.meta.url)), "..");
const root = join(web, "src/ui/charts/bklit");

const items = new Map();
const queue = [...ITEMS];
while (queue.length) {
  const name = queue.shift();
  if (items.has(name)) continue;
  const res = await fetch(`${REGISTRY}/${name}.json`);
  if (!res.ok) throw new Error(`${name}: ${res.status}`);
  const item = await res.json();
  items.set(name, item);
  for (const dep of item.registryDependencies ?? []) {
    if (!dep.startsWith("@bklit/")) throw new Error(`${name} needs ${dep}, which is not a Bklit item`);
    queue.push(dep.slice("@bklit/".length));
  }
}

rmSync(root, { recursive: true, force: true });
const npm = new Set();
for (const item of items.values()) {
  for (const d of item.dependencies ?? []) npm.add(d);
  for (const file of item.files ?? []) {
    const target = join(root, file.target ?? file.path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, file.content.replaceAll('"@/lib/utils"', '"@/ui/charts/bklit/lib/utils"'));
  }
}

console.log(`Copied ${items.size} items: ${[...items.keys()].join(", ")}`);
console.log(`npm packages they use: ${[...npm].sort().join(", ")}`);
if (!process.argv.includes("--no-patch")) {
  execFileSync("git", ["apply", "--3way", "scripts/bklit-local.patch"], { cwd: web, stdio: "inherit" });
  console.log("Applied scripts/bklit-local.patch");
}
