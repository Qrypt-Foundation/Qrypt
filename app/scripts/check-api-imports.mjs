// Vercel transpiles each API file to .js but keeps import specifiers as written, so a relative "./x.ts" import anywhere
// in an API route's module graph fails at runtime with ERR_MODULE_NOT_FOUND. Fail the build instead.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, normalize, relative } from "node:path";
import { fileURLToPath } from "node:url";

const app = join(dirname(fileURLToPath(import.meta.url)), "..");
const api = join(app, "api");
const spec = /(?:from|import)\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g;
const seen = new Set();
const stack = readdirSync(api).filter((f) => f.endsWith(".ts")).map((f) => join(api, f));
const bad = [];
while (stack.length) {
  const file = stack.pop();
  if (seen.has(file) || !existsSync(file)) continue;
  seen.add(file);
  for (const [, s] of readFileSync(file, "utf8").matchAll(spec)) {
    const target = normalize(join(dirname(file), s));
    if (s.endsWith(".js")) stack.push(target.replace(/\.js$/, ".ts"));
    else if (!s.endsWith(".json")) bad.push(`${relative(app, file)} imports "${s}"`);
  }
}
if (bad.length) {
  console.error("API imports must use .js specifiers (Vercel runs the transpiled .js files):\n  " + bad.join("\n  "));
  process.exit(1);
}
console.log(`API module graph: ${seen.size} files, all relative imports use .js`);
