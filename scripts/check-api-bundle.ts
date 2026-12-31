// What Vercel's build command makes of the API: app/scripts/bundle-api.mjs, run on a copy of the sources.
//
//   tsx scripts/check-api-bundle.ts
//
// Every function must keep its handlers and its `config`, need nothing but Node, and answer. A build that cannot bundle must
// fail and leave the sources alone. What the bundled code answers is up to scripts/check-api.ts, which runs the API's suite on it.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { checks } from "./lib/check.ts";

const { check, failed } = checks();
const root = resolve(import.meta.dirname, "..");
const copy = mkdtempSync(join(tmpdir(), "qrypt-api-"));
for (const path of ["app/api", "app/src/lib", "app/scripts", "app/package.json", "packages", "deployments"]) cpSync(join(root, path), join(copy, path), { recursive: true });
for (const path of ["node_modules", "app/node_modules"]) symlinkSync(join(root, path), join(copy, path));

const at = (...path: string[]) => join(copy, "app", ...path);
const sources = () => readdirSync(at("api")).map((f) => readFileSync(at("api", f), "utf8")).join("");
const run = (env: Record<string, string>) => spawnSync(process.execPath, [at("scripts/bundle-api.mjs")], { encoding: "utf8", env: { ...process.env, CI: "", ...env } });
const names = readdirSync(join(root, "app/api")).filter((f) => !f.startsWith("_")).map((f) => f.replace(/\.ts$/, ""));

try {
  const before = sources();
  check(run({}).status === 0 && sources() === before && !existsSync(at("api-dist")), "outside a build server the sources stay as they are");

  const [first] = names;
  const source = readFileSync(at("api", `${first}.ts`), "utf8");
  for (const [what, broken] of [
    ["a missing import", `${source}\nimport "./_nothing.js"\n`],
    ["an error while loading", `${source}\nthrow Error("not this one")\n`],
  ]) {
    writeFileSync(at("api", `${first}.ts`), broken);
    const now = sources();
    check(run({ CI: "1" }).status !== 0 && sources() === now, `${what} fails the build before any function is replaced`);
  }
  writeFileSync(at("api", `${first}.ts`), source);

  const built = run({ CI: "1" });
  check(built.status === 0, `the API bundles${built.status ? `:\n${built.stderr}` : ""}`);
  check(names.every((n) => existsSync(at("api-dist", `${n}.mjs`))), `every function is bundled (${names.join(", ")})`);
  for (const name of names) {
    const bundle = readFileSync(at("api-dist", `${name}.mjs`), "utf8");
    const imported = [...bundle.matchAll(/^import .*?"([^"]+)";/gm)].map(([, from]) => from.replace(/^node:/, ""));
    const now = await import(pathToFileURL(at("api", `${name}.ts`)).href);
    const was = await import(pathToFileURL(join(root, "app/api", `${name}.ts`)).href);
    const config = was.config && JSON.stringify(was.config);
    check(
      // Vercel reads `config` out of the entry's text, without running it.
      readFileSync(at("api", `${name}.ts`), "utf8").includes(config ? `export const config = ${config}\n` : `export * from "../api-dist/${name}.mjs"`) &&
        Object.keys(now).sort().join() === Object.keys(was).sort().join() &&
        imported.every((m) => builtinModules.includes(m)),
      `/api/${name} keeps its exports and ${config ?? "no config"}, and needs only Node`,
    );
  }
  const thrower = `const { POST } = await import(${JSON.stringify(pathToFileURL(at("api-dist/hegota.mjs")).href)}); await POST({}).catch((e) => console.log(e.stack))`;
  const stack = spawnSync(process.execPath, ["--enable-source-maps", "--input-type=module", "-e", thrower], { encoding: "utf8" });
  check(/app\/api\/hegota\.ts:\d+/.test(stack.stdout), "a stack trace names the line of the source");
} finally {
  rmSync(copy, { recursive: true, force: true });
}
console.log(failed() ? `FAIL (${failed()} failed)` : "PASS");
process.exit(failed() ? 1 : 0);
