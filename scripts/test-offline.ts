// Every suite that needs no devnet, no key and no server, one after another. CI runs this same list.
//   pnpm test:offline                      all of them (the browser ones need the app and extension builds first)
//   pnpm test:offline unit                 only the ones without a browser
//   pnpm test:offline browser              only the ones that drive the built site or extension in Chromium
//   pnpm test:offline "Browser: ..."       one of the browser groups below, as CI's parallel jobs do
//   pnpm test:offline --groups             the names of the browser groups, as JSON
// To add a suite, add its command here. A browser group is one CI job: keep each near five minutes there, where a scenario takes up to twice as long as on a laptop.
import { spawnSync } from "node:child_process";

const UNIT = [
  "pnpm test:hegota",
  "pnpm test:phrase",
  "pnpm test:payment",
  "pnpm test:poll",
  "pnpm test:keys",
  "pnpm test:typed-data",
  "pnpm test:pay-request",
  "pnpm test:agile",
  "pnpm test:swap-encoding",
  "pnpm test:release",
  "tsx --test scripts/check-shares.ts",
  "tsx --test scripts/check-chain-reads.ts",
  "pnpm check:api",
  "tsx scripts/check-api-bundle.ts",
  "tsx --import ./scripts/lib/api-stub/register.mjs scripts/check-push-watcher.ts",
];
const BROWSER: Record<string, string[]> = {
  "Browser: inspector and extension": ["tsx scripts/e2e-inspector.ts", "tsx scripts/e2e-extension-offline.ts", "tsx scripts/check-extension-zip.ts", "tsx scripts/e2e-startup-offline.ts"],
};
/** One CI job for each share of a long suite. The suite deals its scenarios out itself (scripts/lib/pick.ts), so none is left out. */
const split = (name: string, script: string, shares: number) => {
  for (let i = 1; i <= shares; i++) BROWSER[`Browser: ${name} ${i} of ${shares}`] = [`tsx ${script} ${i}/${shares}`];
};
split("wallet", "scripts/e2e-wallet-offline.ts", 5);
split("lifecycle", "scripts/e2e-lifecycle-offline.ts", 4);
// The same wallet on the rules expected on devnet-2, built for them. Every kind of transaction once. The whole suite runs the same way.
const NEXT = ["create and pay", "rotate the key", "replace phrase", "two devices before", "swap through", "a dapp request", "a top-up that is lost"];
BROWSER["Browser: wallet on the next network's rules"] = [
  `tsx scripts/with-rules.ts 8141-tree-hash-b02c5f5f -- bash -c 'pnpm --filter app build && tsx scripts/e2e-wallet-offline.ts ${NEXT.map((name) => JSON.stringify(name)).join(" ")}'`,
];

const args = process.argv.slice(2);
if (args[0] === "--groups") {
  console.log(JSON.stringify(Object.keys(BROWSER)));
  process.exit(0);
}
const groups: Record<string, string[]> = { unit: UNIT, browser: Object.values(BROWSER).flat(), ...BROWSER };
const unknown = args.find((g) => !Object.hasOwn(groups, g));
if (unknown) throw Error(`there is no group "${unknown}". There are: ${Object.keys(groups).join(", ")}`);
const commands = (args.length ? args : ["unit", "browser"]).flatMap((g) => groups[g]);

// check:api runs its live half when the active network answers, and reads .env.local. Neither belongs in an offline run.
const env = { ...process.env, QPAY_NODE_RPC: "http://127.0.0.1:1", BLOB_READ_WRITE_TOKEN: "" };
const github = Boolean(process.env.GITHUB_ACTIONS);

const results: { command: string; ok: boolean; seconds: number }[] = [];
for (const command of commands) {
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
