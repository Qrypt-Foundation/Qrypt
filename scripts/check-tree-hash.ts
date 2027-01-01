// Compares packages/protocol/src/hegota-tree-hash.ts with the EIP's own Python on random transactions. Not part of CI:
// it needs python3 and, without --python, the network.
//
//   node_modules/.bin/tsx scripts/check-tree-hash.ts [--python frame_tx_hashes.py] [--count 500] [--seed 1]
//
// Without --python it downloads assets/eip-8141/frame_tx_hashes.py at the pinned commit into a new temporary directory,
// refuses other bytes, and deletes it afterwards. The Python has no function for the `Transaction` container, so the
// driver below assembles `proofsRoot`, `txRoot` and `payloadHash` from its hash functions, as the EIP's
// `ssz_transaction` does. The payload root, signing preimage and signature and transaction hashes are the file's own.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { concat, toHex, type Hex } from "viem";
import * as tree from "../packages/protocol/src/hegota-tree-hash.ts";

const COMMIT = "b02c5f5f8915879a3fad6748505c53c9709d3742";
const SOURCE = `https://raw.githubusercontent.com/ethereum/EIPs/${COMMIT}/assets/eip-8141/frame_tx_hashes.py`;
const SHA256 = "f419fd31b6e13813d59d43a2d7bbcfd224b505ee4a13c8a01221351c545e8b2a";

const DRIVER = `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("frame_tx_hashes", sys.argv[1])
m = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = m
spec.loader.exec_module(m)
b = lambda h: bytes.fromhex(h[2:])
h = lambda x: "0x" + x.hex()

def run(t):
    frames = [m.Frame(f["mode"], f["flags"], b(f["target"]),
                      m.FrameGasAmounts(int(f["execution"]), int(f["state"])), int(f["value"]), b(f["data"]))
              for f in t["frames"]]
    tx = m.FrameTx(int(t["chainId"]), [int(k) for k in t["nonceKeys"]], int(t["nonce"]), b(t["sender"]), frames,
                   m.FrameTxFees(int(t["maxFee"]), int(t["priorityFee"])), [b(x) for x in t["blobs"]])
    proofs = [f.data[m.claim_length(f.data):] for f in frames if f.mode == m.PROOF]
    proofs_root = m.progressive_list_root([m.progressive_byte_list_root(p) for p in proofs])
    root = m.payload_root(tx)
    tx_root = m.hash_nodes(root, proofs_root)
    return {
        "payloadRoot": h(root),
        "signingPreimage": h(m.signing_preimage(tx)),
        "sigHash40": h(m.compute_sig_hash_40(tx)),
        "sigHash": h(m.compute_sig_hash(tx)),
        "txHash": h(m.compute_tx_hash(tx)),
        "proofsRoot": h(proofs_root),
        "txRoot": h(tx_root),
        "payloadHash": h(tx_root[:32]),
    }

json.dump([run(t) for t in json.load(sys.stdin)], sys.stdout)
`;

const { values } = parseArgs({
  options: { python: { type: "string" }, count: { type: "string", default: "500" }, seed: { type: "string", default: "1" } },
});
const count = Number(values.count);
const seed = values.seed;

/** A reproducible stream: SHA-256 of the seed and a counter. */
let block = Buffer.alloc(0);
let blocks = 0;
function random(length: number) {
  while (block.length < length) {
    block = Buffer.concat([block, createHash("sha256").update(`${seed}:${blocks++}`).digest()]);
  }
  const out = block.subarray(0, length);
  block = block.subarray(length);
  return new Uint8Array(out);
}
const below = (n: number) => Buffer.from(random(4)).readUInt32BE() % n;
const pick = <T>(items: T[]) => items[below(items.length)];
const hex = (length: number) => toHex(random(length));
/** Zero, one, the maximum, or a value of any bit length up to `bits`. */
function uint(bits: number) {
  const max = (1n << BigInt(bits)) - 1n;
  const any = BigInt(toHex(random(bits / 8))) >> BigInt(below(bits));
  return pick([0n, 1n, max, any, any, any, any, any]);
}
/** Lengths on both sides of the sizes where a progressive tree of 40-byte chunks grows a level, and anything between. */
function length() {
  const edge = pick([0, 40, 200, 840, 3400, 13640]) + pick([-1, 0, 1]);
  return pick([below(100), below(100), below(100), Math.max(edge, 0), below(1000), 0]);
}
function frame(): tree.TreeHashFrame {
  const mode = pick([0, 1, 2, 3, 3, below(256)]);
  let data: Hex = hex(length());
  if (mode === 3) {
    const k = 32 + below(33);
    const m = 32 + below(33);
    const key = random(k);
    key[below(k)] |= 1;
    const msg = below(2) ? toHex(new Uint8Array(m)) : hex(m);
    data = concat([toHex(new Uint8Array([k, m])), toHex(key), msg, hex(pick([0, 1, 65, 6772, length()]))]);
  }
  return {
    mode,
    flags: pick([0, 3, 4, below(256)]),
    target: hex(20),
    execution: uint(64),
    state: uint(64),
    value: uint(256),
    data,
  };
}
const times = <T>(n: number, make: () => T) => Array.from({ length: n }, make);
/** List lengths around 1, 5, 21 and 85, mostly short. */
const items = () => pick([0, 1, 2, below(6), below(6), below(23)]);
const transaction = (): tree.TreeHashTx => ({
  chainId: uint(256),
  nonceKeys: times(items(), () => uint(256)),
  nonce: uint(64),
  sender: hex(20),
  frames: times(pick([items(), items(), items(), items(), 20 + below(4), 64, 84 + below(4)]), frame),
  maxFee: uint(128),
  priorityFee: uint(128),
  blobs: times(items(), () => hex(32)),
});

async function python() {
  if (values.python) return { path: resolve(values.python), done: () => {} };
  const response = await fetch(SOURCE);
  if (!response.ok) throw Error(`${SOURCE}: HTTP ${response.status}`);
  const source = Buffer.from(await response.arrayBuffer());
  const got = createHash("sha256").update(source).digest("hex");
  if (got !== SHA256) throw Error(`${SOURCE} has SHA-256 ${got}, expected ${SHA256}`);
  const directory = mkdtempSync(join(tmpdir(), "tree-hash-"));
  const path = join(directory, "frame_tx_hashes.py");
  writeFileSync(path, source);
  return { path, done: () => rmSync(directory, { recursive: true }) };
}

const txs = times(count, transaction);
const input = JSON.stringify(txs, (_, v) => (typeof v === "bigint" ? v.toString() : v));
const reference = await python();
let expected: Record<string, string>[];
try {
  const sha256 = createHash("sha256").update(readFileSync(reference.path)).digest("hex");
  console.log(`reference: ${values.python ? reference.path : SOURCE}`);
  console.log(`SHA-256 ${sha256}${sha256 === SHA256 ? "" : `, NOT the file at ${COMMIT}`}`);
  expected = JSON.parse(
    execFileSync("python3", ["-I", "-c", DRIVER, reference.path], { input, encoding: "utf8", maxBuffer: 1 << 28 }),
  );
} finally {
  reference.done();
}

let compared = 0;
const mismatches: string[] = [];
txs.forEach((tx, i) => {
  for (const [name, want] of Object.entries(expected[i])) {
    const got = tree[name as "payloadRoot"](tx);
    compared++;
    if (got !== want) mismatches.push(`transaction ${i} ${name}: ${got}, expected ${want}`);
  }
});
const frames = txs.flatMap((tx) => tx.frames);
console.log(
  `seed ${seed}: ${txs.length} transactions, ${frames.length} frames (${frames.filter((f) => f.mode === 3).length} proof), ` +
    `at most ${Math.max(...txs.map((tx) => tx.frames.length))} frames and ${Math.max(...frames.map((f) => (f.data.length - 2) / 2))} data bytes`,
);
for (const line of mismatches.slice(0, 20)) console.log(line);
console.log(`${compared} hashes compared, ${mismatches.length} differ`);
if (mismatches.length || compared !== 8 * count) process.exit(1);
