// Every suite that needs no devnet, no key and no server, one after another. CI runs this same list.
//   pnpm test:offline              all of them (the browser ones need `pnpm --filter app build` first)
//   pnpm test:offline unit         only the ones without a browser
//   pnpm test:offline browser      only the ones that drive the built site or extension in Chromium
// To add a suite, add its command here.
import { spawnSync } from "node:child_process";

const SUITES = {
  unit: [
    "pnpm test:hegota",
    "pnpm test:phrase",
    "pnpm test:payment",
    "pnpm test:keys",
    "pnpm test:typed-data",
    "pnpm test:pay-request",
    "pnpm test:agile",
    "pnpm test:swap-encoding",
    "pnpm test:release",
    "pnpm check:api",
  ],
  browser: ["tsx scripts/e2e-inspector.ts", "tsx scripts/e2e-wallet-offline.ts", "tsx scripts/e2e-lifecycle-offline.ts", "tsx scripts/e2e-extension-offline.ts", "tsx scripts/check-extension-zip.ts"],
};

const groups = process.argv.slice(2);
const unknown = groups.find((g) => !Object.hasOwn(SUITES, g));
if (unknown) throw Error(`there is no group "${unknown}": use ${Object.keys(SUITES).join(" or ")}`);

// check:api runs its live half when the active network answers, and reads .env.local. Neither belongs in an offline run.
const env = { ...process.env, QPAY_NODE_RPC: "http://127.0.0.1:1", BLOB_READ_WRITE_TOKEN: "" };
const github = Boolean(process.env.GITHUB_ACTIONS);

const results: { command: string; ok: boolean; seconds: number }[] = [];
for (const command of Object.entries(SUITES).flatMap(([group, commands]) => (groups.length === 0 || groups.includes(group) ? commands : []))) {
  console.log(github ? `::group::${command}` : `\n$ ${command}`);
  const start = Date.now();
  const { status } = spawnSync(command, { shell: true, stdio: "inherit", env });
  if (github) console.log("::endgroup::");
  if (github && status !== 0) console.log(`::error::${command} failed`);
  results.push({ command, ok: status === 0, seconds: Math.round((Date.now() - start) / 1000) });
}
console.log("");
for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"} ${r.command} (${r.seconds} s)`);
process.exit(results.every((r) => r.ok) ? 0 : 1);
