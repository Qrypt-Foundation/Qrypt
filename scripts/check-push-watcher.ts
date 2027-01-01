// The push watcher (scripts/push-watcher.ts) in this process, against a stub node, a stub push service and a stub Blob store:
// no network, no keys, no real push.
//
//   npx tsx --import ./scripts/lib/api-stub/register.mjs scripts/check-push-watcher.ts
//
// Covers that one slow browser does not hold up the others, that each browser gets its own notifications in order and once,
// when the cursor moves, and what expired subscriptions cost the store.
import { createECDH, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http, { createServer, type RequestListener, type RequestOptions } from "node:http";
import https from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeEventTopics, erc20Abi, keccak256, pad, toHex, type Address } from "viem";
import webpush from "web-push";
import { PUSH_PATH, type Subscriptions } from "../app/api/_push.ts";
import type { PushRecord } from "../app/src/lib/push-format.ts";
import { deployment } from "../packages/protocol/src/deployment.ts";
import { network } from "../packages/protocol/src/networks.ts";
import { stub as blob } from "./lib/api-stub/blob.mjs";
import { checks } from "./lib/check.ts";

const { check, failed } = checks();
/** The watcher's own log, shown only when a check fails. */
const watcherLog: string[] = [];
const print = console.log;
console.log = (line: string) => void (/^\d{4}-\d\d-\d\dT/.test(line) ? watcherLog.push(line) : print(line));

// The watcher sleeps seconds between polls, so its clock runs faster than ours.
const SPEED = 20;
const realTimeout = globalThis.setTimeout;
const realNow = Date.now;
const began = realNow();
globalThis.setTimeout = ((job: (...args: unknown[]) => void, ms = 0, ...args: unknown[]) => realTimeout(job, ms / SPEED, ...args)) as typeof setTimeout;
Date.now = () => began + (realNow() - began) * SPEED;
const sleep = (ms: number) => new Promise((r) => realTimeout(r, ms));
async function until(what: string, done: () => boolean) {
  for (let i = 0; i < 500; i++) {
    if (done()) return;
    await sleep(10);
  }
  check(false, `timed out waiting until ${what}`);
}
const serve = async (listener: RequestListener) => {
  const server = createServer(listener);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return (server.address() as AddressInfo).port;
};

// ---- The node -----------------------------------------------------------------------------------------------------------
const START = 1000;
const chain = { head: START, logs: [] as { block: number; to: Address }[], failFrom: Infinity };
const [TRANSFER] = encodeEventTopics({ abi: erc20Abi, eventName: "Transfer" });
const rpcPort = await serve((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const { id, method, params } = JSON.parse(body);
    const answer = (): unknown => {
      if (method === "eth_chainId") return toHex(network.chainId);
      if (method === "eth_blockNumber") return toHex(chain.head);
      if (method === "eth_getBlockByNumber") return { number: "0x0", hash: network.genesisHash, transactions: [] };
      const { fromBlock, toBlock, topics } = params[0];
      const wanted = new Set([topics[2]].flat());
      return chain.logs.flatMap(({ block, to }, i) =>
        block < Number(fromBlock) || block > Number(toBlock) || !wanted.has(pad(to))
          ? []
          : [{ address: deployment.usdc, topics: [TRANSFER, pad("0xdead"), pad(to)], data: pad(toHex(5_000_000 + i)), blockNumber: toHex(block), logIndex: toHex(i), transactionHash: keccak256(toHex(i)), blockHash: keccak256(toHex(block)), transactionIndex: "0x0", removed: false }],
      );
    };
    if (method === "eth_getLogs" && Number(params[0].fromBlock) >= chain.failFrom) return void req.socket.destroy();
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ jsonrpc: "2.0", id, result: answer() }));
  });
});

// ---- The push service ---------------------------------------------------------------------------------------------------
/** Browsers by name, whose answers a scenario scripts: a status after `ms`, none at all, or one cut short. */
const behaviour = new Map<string, { status?: number; ms?: number; silent?: boolean; cut?: boolean }>();
let received: string[] = [];
const open = new Map<string, number>();
const total = () => [...open.values()].reduce((a, b) => a + b, 0);
let most = 0;
let mostOfOne = 0;
const pushPort = await serve((req, res) => {
  const name = req.url!.split("/").pop()!;
  received.push(name);
  open.set(name, (open.get(name) ?? 0) + 1);
  most = Math.max(most, total());
  mostOfOne = Math.max(mostOfOne, open.get(name)!);
  res.on("close", () => open.set(name, open.get(name)! - 1));
  const { status = 201, ms = 20, silent = false, cut = false } = behaviour.get(name) ?? {};
  req.resume();
  if (cut) return void res.writeHead(status, { "content-length": "2" }).write("x", () => res.socket?.destroy());
  if (!silent) realTimeout(() => res.writeHead(status).end(), ms);
});
https.request = ((o: RequestOptions, answered: (res: http.IncomingMessage) => void) =>
  http.request({ ...o, hostname: "127.0.0.1", port: pushPort, agent: undefined, timeout: o.timeout && o.timeout / SPEED }, answered)) as typeof https.request;

// ---- The store, and the watcher -----------------------------------------------------------------------------------------
const receiver = createECDH("prime256v1");
receiver.generateKeys();
const keys = { p256dh: receiver.getPublicKey("base64url"), auth: randomBytes(16).toString("base64url") };
const accounts = new Map<string, Address>();
const account = (name: string) => accounts.get(name) ?? accounts.set(name, pad(toHex(0xacc000 + accounts.size), { size: 20 })).get(name)!;
const record = (who: string, browser = who): PushRecord => ({ v: 1, account: account(who), subscription: { endpoint: `https://fcm.googleapis.com/fcm/send/${browser}`, keys } });
const names = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}-${i}`);
const stored = () => (JSON.parse(blob.blobs.get(PUSH_PATH)!.body) as Subscriptions).records.map((r) => r.subscription.endpoint.split("/").pop()!);
let etag = 0;
const store = (records: PushRecord[]) => blob.blobs.set(PUSH_PATH, { body: JSON.stringify({ records }), etag: `"written-${++etag}"`, uploadedAt: new Date() });

const burst = names("burst", 50);
const gone = names("gone", 5);
const silent = names("silent", 3);
const late = names("late", 10);
const all = [...burst, "merchant", "beside", ...gone, ...silent, "cut", "after", ...late, "blocked", "paid"].map((name) => record(name));
// Two accounts in one browser share its endpoint.
all.push(record("second", "merchant"));
// The same phrase has the same addresses on the next network, which has a watcher of its own.
const elsewhere = { ...record("paid", "on-another-network"), network: "1-next" };
store([...all, elsewhere]);

const dir = mkdtempSync(join(tmpdir(), "push-watcher-"));
const state = join(dir, "cursor.json");
writeFileSync(state, JSON.stringify({ chainId: Number(network.chainId), lastBlock: String(START) }));
const cursor = () => Number(JSON.parse(readFileSync(state, "utf8") || "{}").lastBlock);
const vapid = webpush.generateVAPIDKeys();
Object.assign(process.env, {
  QPAY_NODE_RPC: `http://127.0.0.1:${rpcPort}`,
  QRYPT_PUSH_STATE: state,
  QRYPT_PUSH_REFRESH_MS: String(24 * 3600_000),
  BLOB_READ_WRITE_TOKEN: "stub",
  VAPID_PUBLIC_KEY: vapid.publicKey,
  VAPID_PRIVATE_KEY: vapid.privateKey,
});
process.loadEnvFile = () => {}; // this machine's real keys stay out of it
await import("./push-watcher.ts");

/** Pays the accounts, one payment a block or all in one, and waits until the watcher is done with them. */
async function pay(who: string[], blocks = 1) {
  received = [];
  most = mostOfOne = 0;
  const from = chain.head;
  chain.logs.push(...who.map((name, i) => ({ block: from + 1 + Math.floor((i * blocks) / who.length), to: account(name) })));
  chain.head = from + blocks;
  return { from, done: () => until("the cursor reaches the head", () => cursor() === chain.head) };
}
/** The amounts in the watcher's log of pushes to these accounts since line `since`. A later payment is a larger one. */
const amounts = (who: string[], since: number) => {
  const shown = who.map((name) => `to ${account(name).slice(0, 6)}…${account(name).slice(-4)}`);
  return watcherLog.slice(since).flatMap((line) => (shown.some((to) => line.includes(to)) ? [Number(/Received ([\d.]+)/.exec(line)![1])] : []));
};
const once = (who: string[]) => JSON.stringify([...received].sort()) === JSON.stringify([...who].sort());

{
  await (await pay(burst)).done();
  check(once(burst), "50 payments in one block reach their 50 browsers once each");
  check(most > 10 && most <= 20, `they are sent side by side, at most 20 at once (${most})`);
}
{
  behaviour.set("merchant", { ms: 60 });
  const said = watcherLog.length;
  const { from, done } = await pay(["merchant", "second", "merchant", "beside", "merchant"]);
  await until("a push is open", () => total() > 0);
  check(cursor() === from, "the cursor waits for the notifications, so a crash sends them again instead of losing them");
  await done();
  check(received.filter((n) => n === "merchant").length === 4 && mostOfOne === 1, "one browser gets its notifications one after another, also those of its second account");
  const sent = amounts(["merchant", "second"], said);
  check(sent.length === 4 && sent.every((value, i) => i === 0 || value > sent[i - 1]), `and in the order of its payments (${sent.join(", ")})`);
  check(received.indexOf("beside") < received.lastIndexOf("merchant"), "and does not hold up another browser");
}
{
  for (const name of gone) behaviour.set(name, { status: 410 });
  const was = { ...blob.ops };
  const kept = stored().filter((n) => !gone.includes(n));
  // While the watcher deletes, an owner of an expired subscription turns notifications on again, through another instance.
  blob.beforePut = async () => void store([...(JSON.parse(blob.blobs.get(PUSH_PATH)!.body) as Subscriptions).records, record("gone-0", "renewed")]);
  await (await pay([...gone, ...gone, "beside"])).done();
  check(once([...gone, "beside"]), "an expired subscription is tried once, not once per payment");
  check(JSON.stringify(stored()) === JSON.stringify([...kept, "renewed"]), "all expired ones are deleted, and nothing else, not even a subscription renewed meanwhile");
  check(blob.ops.put - was.put === 2 && blob.ops.get - was.get === 2, `5 expired cost one read and one write, and one more of each for the lost race (${blob.ops.get - was.get}, ${blob.ops.put - was.put})`);
  const { put } = blob.ops;
  await (await pay([...gone, "beside"])).done();
  check(once(["beside"]) && blob.ops.put === put, "the next payment to them sends and writes nothing");
}
{
  for (const name of silent) behaviour.set(name, { silent: true });
  behaviour.set("cut", { cut: true });
  await (await pay([...silent, "cut", "after"])).done();
  await (await pay(["after"])).done();
  check(once(["after"]), "a push service that never answers, or cuts its answer short, is given up, and the next block is notified");
}
{
  const { from } = await pay(late, 1000);
  chain.failFrom = from + 501;
  await until("the first half is done", () => cursor() === from + 500);
  await sleep(500);
  check(cursor() === from + 500, "a catch-up whose node drops the connection stops at the last range that was notified");
  chain.failFrom = Infinity;
  await until("the cursor reaches the head", () => cursor() === chain.head);
  check(once(late), "and goes on from there, with nothing lost or sent twice");
}
{
  behaviour.set("blocked", { status: 410 });
  blob.blocked = true;
  await (await pay(["paid", "blocked"])).done();
  blob.blocked = false;
  await sleep(400);
  check(once(["paid", "blocked"]), "a store that refuses the clean-up does not make the watcher send again");
}

rmSync(dir, { recursive: true });
if (failed()) print(watcherLog.join("\n"));
console.log(failed() ? `FAIL ${failed()} check(s)` : "PASS");
process.exit(failed() ? 1 : 0);
