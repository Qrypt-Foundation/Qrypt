// The extension the built site offers for download: that it is this source's and this network's, that the landing page
// links to it, and that Chromium loads it. No network, no keys. Needs `pnpm --filter app build` first.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chainIdHex, network, networkLabel } from "../packages/protocol/src/networks.ts";
import { extensionUrl, launchWithExtension } from "./lib/extension-browser.ts";

const ROOT = resolve(import.meta.dirname, "..");
const DIST = resolve(ROOT, "app/dist");
const zip = join(DIST, "qrypt-extension.zip");
assert(existsSync(zip), "build the app first: pnpm --filter app build");
assert(readFileSync(join(DIST, "index.html"), "utf8").includes('href="/qrypt-extension.zip"'), "the landing page does not link to the extension");
assert(!existsSync(resolve(ROOT, "app/public/qrypt-extension.zip")), "app/public holds a packed extension, which could be stale. Delete it");

const dir = mkdtempSync(join(tmpdir(), "qrypt-extension-"));
try {
  const unpacked = join(dir, "unpacked");
  execFileSync("unzip", ["-q", zip, "-d", unpacked]);
  const text = (name: string) => readFileSync(join(unpacked, name), "utf8");
  const manifest = JSON.parse(text("manifest.json"));
  const source = JSON.parse(readFileSync(resolve(ROOT, "extension/static/manifest.json"), "utf8"));
  assert.equal(manifest.version, source.version);
  assert.equal(manifest.name, source.name, "a test build was packed");
  assert(manifest.description.includes(networkLabel), manifest.description);
  assert.deepEqual(manifest.host_permissions, [`${new URL(network.rpc).origin}/*`, "https://www.qrypt.money/*"]);
  assert(text("background.js").includes(chainIdHex), "background.js is for another chain");
  assert(!/__QRYPT_/.test(text("background.js") + text("inpage.js") + text("manifest.json")), "an unfilled network token");
  console.log(`PASS extension ${manifest.version} is built from this source for ${networkLabel}`);

  const { context, id } = await launchWithExtension([], unpacked);
  try {
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(extensionUrl(id, "wallet.html"));
    await page.getByRole("button", { name: "Create a new wallet" }).first().waitFor({ timeout: 20_000 });
    assert.deepEqual(errors, []);
    console.log("PASS Chromium loads it and it offers to create a wallet");
  } finally {
    await context.close();
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
