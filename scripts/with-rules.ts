// Runs a command with the active network under another set of transaction rules, to try the wallet on the next network's rules
// before that network exists:
//
//   npx tsx scripts/with-rules.ts 8141-tree-hash-b02c5f5f -- pnpm test:offline "Browser: wallet 1 of 5"
//
// It changes the `envelope` of the active record in networks.json while the command runs and puts the file back after, also when
// the command fails or is stopped. Build the app inside the command, since a build carries the rules with it.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { ENVELOPES } from "../packages/protocol/src/hegota.ts";

const [envelope, dashes, command, ...args] = process.argv.slice(2);
assert((ENVELOPES as string[]).includes(envelope) && dashes === "--" && command, `usage: with-rules.ts <${ENVELOPES.join(" | ")}> -- <command>`);
const file = resolve(import.meta.dirname, "../packages/protocol/src/networks.json");
const before = readFileSync(file, "utf8");
const networks = JSON.parse(before);
networks.networks[networks.active].envelope = envelope;
writeFileSync(file, JSON.stringify(networks, null, 2) + "\n");
const child = spawn(command, args, { stdio: "inherit" });
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => child.kill(signal));
child.on("close", (code) => {
  writeFileSync(file, before);
  process.exit(code ?? 1);
});
