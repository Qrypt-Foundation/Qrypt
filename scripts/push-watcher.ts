// Payment notifications. Runs on any always-on machine with the VAPID keys in .qpay/push.env:
//   nohup pnpm push-watcher > .qpay/push-watcher.log 2>&1 < /dev/null & disown
//
// Every 15 minutes it reloads the push subscriptions that accounts registered through /api/push, one document in the private
// Vercel Blob store, so turning notifications on can take that long to start working. QRYPT_PUSH_REFRESH_MS changes it.
// Every few seconds it reads new `Transfer` logs to those accounts on the Hegotá network in networks.json (USDC, tEUR, and ETH through the
// EIP-7708 log from 0xff…fe) and sends each subscribed browser a Web Push. Subscriptions the push service reports gone are deleted.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { get } from "@vercel/blob";
import webpush, { WebPushError } from "web-push";
import { createPublicClient, formatUnits, getAddress, http, parseAbiItem, toHex, zeroAddress, type Address } from "viem";
import { deployment } from "../packages/protocol/src/deployment.ts";
import { hegota } from "../packages/protocol/src/hegota-network.ts";
import { network } from "../packages/protocol/src/networks.ts";
import { checkNetwork } from "../packages/protocol/src/profiles.ts";
import { PUSH_PATH, sameSubscription, unsubscribe, type Subscriptions } from "../app/api/_push.ts";
import { isPushEndpoint, type PushRecord } from "../app/src/lib/push-format.ts";
import { ROOT, STATE_DIR } from "./lib/config.ts";

process.loadEnvFile(resolve(STATE_DIR, "push.env"));
if (existsSync(resolve(ROOT, ".env.local"))) process.loadEnvFile(resolve(ROOT, ".env.local"));
for (const name of ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "BLOB_READ_WRITE_TOKEN"]) {
  if (!process.env[name]) throw new Error(`${name} is missing (.qpay/push.env, .env.local)`);
}
webpush.setVapidDetails(process.env.VAPID_SUBJECT ?? "https://qrypt.money", process.env.VAPID_PUBLIC_KEY!, process.env.VAPID_PRIVATE_KEY!);

const RPC = process.env.QPAY_NODE_RPC ?? network.rpc;
const STATE_FILE = process.env.QRYPT_PUSH_STATE ?? resolve(STATE_DIR, "push-watcher.json");
const POLL_MS = 4_000;
/**
 * A reload is a read, and a read is free only when Vercel's CDN has the document. It may not, above all before the first
 * subscription, when there is no document to cache. So count every one: 15 minutes is 2,976 reads in a month of 31 days, of the
 * 10,000 the Hobby plan includes for everything Qrypt stores. Past those the whole store is blocked for 30 days.
 */
const REFRESH_MS = Number(process.env.QRYPT_PUSH_REFRESH_MS ?? 15 * 60_000);
const MAX_RANGE = 500n;
/** Accounts in one `eth_getLogs` filter, so that many subscriptions cannot grow it past what the node accepts. */
const MAX_TOPICS = 500;
/** After downtime, catch up at most this far back rather than notifying about old payments. */
const MAX_CATCH_UP = 1_000n;
const ETH_LOG_ADDRESS = "0xfffffffffffffffffffffffffffffffffffffffe";

const client = createPublicClient({ transport: http(RPC) });
const transfer = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");
const log = (msg: string) => console.log(`${new Date().toISOString()} ${msg}`);
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

// --- subscriptions ---------------------------------------------------------------------------------------------

/** Lowercase account -> its subscriptions. */
let byAccount = new Map<string, PushRecord[]>();
const total = () => [...byAccount.values()].reduce((n, records) => n + records.length, 0);

/** One read through the CDN cache, which follows a change within a minute. */
async function refreshSubscriptions() {
  const got = await get(PUSH_PATH, { access: "private" });
  const { records } = got?.statusCode === 200 ? ((await new Response(got.stream).json()) as Subscriptions) : { records: [] };
  const before = total();
  byAccount = new Map();
  for (const r of records) {
    if (!isPushEndpoint(r.subscription.endpoint)) continue;
    const account = r.account.toLowerCase();
    byAccount.set(account, [...(byAccount.get(account) ?? []), r]);
  }
  if (total() !== before) log(`${total()} subscription(s) for ${byAccount.size} account(s)`);
}

// --- tokens ----------------------------------------------------------------------------------------------------

/** The only contracts whose transfers notify anyone: ETH, the deployment's USDC and its other tokens. Lowercase address -> display. */
const WATCHED = new Map<string, { symbol: string; decimals: number }>([
  [ETH_LOG_ADDRESS, { symbol: "ETH", decimals: 18 }],
  [deployment.usdc.toLowerCase(), { symbol: "USDC", decimals: 6 }],
  ...deployment.tokens.map((t) => [t.address.toLowerCase(), { symbol: t.symbol, decimals: t.decimals }] as const),
]);

/** Two decimals at least, then as many as the amount needs: 5.00 USDC, 0.000001 USDC, 0.0015 ETH (up to nine decimals for ETH). */
const amount = (value: bigint, decimals: number) =>
  Number(formatUnits(value, decimals)).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: Math.min(decimals, 9) });

// --- delivery --------------------------------------------------------------------------------------------------

async function notify(account: string, payload: { title: string; body: string; tag: string; url: string }) {
  const subs = byAccount.get(account);
  if (!subs) return;
  await Promise.all(
    subs.map(async (record) => {
      try {
        await webpush.sendNotification(record.subscription, JSON.stringify(payload), { TTL: 3600, urgency: "high" });
        log(`pushed "${payload.title}" to ${short(account)} (${new URL(record.subscription.endpoint).hostname})`);
      } catch (e) {
        if (e instanceof WebPushError && (e.statusCode === 404 || e.statusCode === 410)) {
          byAccount.set(account, (byAccount.get(account) ?? []).filter((r) => r !== record));
          await unsubscribe((r) => sameSubscription(r, record));
          log(`dropped an expired subscription for ${short(account)}`);
        } else {
          log(`push to ${short(account)} failed: ${(e as Error).message}`);
        }
      }
    }),
  );
}

// --- chain -----------------------------------------------------------------------------------------------------

// The cursor names its chain: a cursor from another network, or past this chain's head, is not resumable.
let chainId = 0;
function loadCursor(): bigint | null {
  if (!existsSync(STATE_FILE)) return null;
  const saved = JSON.parse(readFileSync(STATE_FILE, "utf8")) as { chainId?: number; lastBlock: string };
  return saved.chainId === chainId ? BigInt(saved.lastBlock) : null;
}
const saveCursor = (block: bigint) => writeFileSync(STATE_FILE, JSON.stringify({ chainId, lastBlock: block.toString() }));

async function poll(last: bigint): Promise<bigint> {
  const head = await client.getBlockNumber();
  if (head <= last) return last;
  if (byAccount.size === 0) return head; // nobody to notify: skip ahead
  const from = last + 1n;
  const to = head - from >= MAX_RANGE ? from + MAX_RANGE - 1n : head;
  const accounts = [...byAccount.keys()].map((a) => getAddress(a));
  const logs = [];
  for (let i = 0; i < accounts.length; i += MAX_TOPICS) {
    logs.push(
      ...(await client.getLogs({
        event: transfer,
        address: [...WATCHED.keys()].map((a) => getAddress(a)),
        args: { to: accounts.slice(i, i + MAX_TOPICS) },
        fromBlock: from,
        toBlock: to,
      })),
    );
  }
  for (const l of logs) {
    // ERC-721 Transfers share the topic but index the token id: four topics, no value.
    if (l.topics.length !== 3 || l.args.value === undefined || !l.args.to || !l.args.from) continue;
    if (l.args.value === 0n || l.args.from.toLowerCase() === l.args.to.toLowerCase()) continue;
    const token = WATCHED.get(l.address.toLowerCase());
    if (!token) continue;
    const from = l.args.from === zeroAddress ? "a mint" : short(l.args.from);
    await notify(l.args.to.toLowerCase(), {
      title: `Received ${amount(l.args.value, token.decimals)} ${token.symbol}`,
      body: `From ${from} · block ${l.blockNumber}`,
      tag: `${l.transactionHash}-${l.logIndex}`,
      url: "/app#activity",
    });
  }
  return to;
}

async function main() {
  chainId = await client.getChainId();
  checkNetwork(hegota, toHex(chainId), (await client.getBlock({ blockNumber: 0n })).hash);
  const head = await client.getBlockNumber();
  const saved = loadCursor();
  let last = saved === null || saved > head || head - saved > MAX_CATCH_UP ? head : saved;
  log(`watching ${RPC} from block ${last + 1n}`);
  await refreshSubscriptions();
  let refreshedAt = Date.now();
  for (;;) {
    try {
      if (Date.now() - refreshedAt > REFRESH_MS) {
        await refreshSubscriptions();
        refreshedAt = Date.now();
      }
      const next = await poll(last);
      if (next !== last) saveCursor((last = next));
    } catch (e) {
      log(`error: ${(e as Error).message}`);
    }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}

void main();
