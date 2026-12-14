// Archive of public Daisugi evidence, and its offline verifier.
//   npx tsx scripts/archive-daisugi.ts           verify docs/research/daisugi-archive offline (no network)
//   npx tsx scripts/archive-daisugi.ts --fetch   rebuild it from the public RPC with read-only calls, then verify
// The archive pins every state read to SNAPSHOT, so rebuilding against the same chain is byte-identical.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import {
  encodeAbiParameters,
  encodeFunctionData,
  erc20Abi,
  getAddress,
  keccak256,
  parseAbi,
  serializeTransaction,
  toHex,
  toRlp,
  type Address,
  type Hex,
} from "viem";
import { decodeTx, encodeTx, type FrameTx } from "@qpay/frametx";
import { daisugi, daisugiLean } from "../packages/protocol/src/profiles.ts";
import deployment from "../deployments/701563864.json";

const RPC = "https://daisugi.fyi/rpc";
const SNAPSHOT = 187245; // Last block the retired chain produced, observed 15 December 2026.
const FORMAT = "qrypt-daisugi-archive-v1";
const dir = new URL("../docs/research/daisugi-archive/", import.meta.url);
const archivePath = new URL("archive.json", dir);
const sumPath = new URL("archive.json.sha256", dir);

const CREATE2_DEPLOYER = "0x4e59b44847b379578588920cA78FbF26c0B4956C";
const LEAN_VERIFIER = "0x6965c62ad830067492f1b5528aaef376a4ac4f76";
const LEAN_WALLET = "0x839c06fffb61f5d0e096d45d2d6d00386b5d6508";
const LEAN_RECIPIENT = "0x7faa0913c6204fe952912bf4a40925d08bdad60e";
const FAUCET = "0x7a40026a3b9a41754a95eec8c92c6b99886f440c";
const TEST_SPENDER = "0x000000000000000000000000000000000000a70a";
const PUBLIC_KEY = "0x63ffab31"; // publicKey() on the lean account
const VERIFIER = "0x2b7ac3f3"; // verifier() on both account templates

// [group, block, hash, label]. Sources: docs/research/*.md and scripts/verify-lean-*.ts.
const TXS: [string, number, Hex, string][] = [
  ["falcon-port", 175113, "0x2c9bcb54805292f941eaa96844469697082902150001b2017ec5a4a243ec3961", "Falcon contracts deployment frame"],
  ...(
    [
      [175117, "0xb9b798075bb0f521d3dcf9e0acb58f3feaeb57c0b4e82f72b583f323b3b7492e", "first sponsored USDC payment"],
      [175142, "0xdedf02d4e4f8f1f433b77bc676808349523f81093318dcdff9f564aea9ce92fb", "api/sponsor payment"],
      [175164, "0xa33d9771a5a73e448b909bdbec2ab24cbf68bfb61a17f7876d8ca3203b3ed973", "swap"],
      [175166, "0xa75d74b6c453bf466d3b9163ba3f93a1c367dbf2f61139b53ed56eb704fb1354", "atomic approval rolled back"],
      [175167, "0x96e7a72d6de28ddddac25c8630a7b8cfe38a2d80c0919955b58935451872538b", "independent approval persisted"],
      [175169, "0x63069c3e0d4cf5932833ff9a0faa52ea9ca010bd78827f329f473baa37db7b0b", "swap"],
      [175170, "0x7f96cb5d56a054a54bb9cb21fe1d8afedcbb20a446853461b324352b4e292134", "swap"],
      [175171, "0xb2d2d1c1ea9d8fea2a85a0528b042d6daf1a218bd5e668da2d37df89e8e0c9dd", "swap"],
      [175172, "0x4e374972ec036268abd1ffbcb7e606a7df31230a675673b4d23c0d3dd9526643", "intentionally failing swap"],
      [175214, "0x550e0341eb0b9810414b20e4cbb1d0dc30ea9feeb1bf45697a889af1bc92e001", "payment via daisugi.fyi"],
      [175217, "0x7e66f1c8c7a8bcf6f4311f04e848ba9e3cf16f1da4ddcaef36fa018ba9378100", "web e2e payment"],
      [175220, "0x207394ef646696f6167535b43a4c9d7da1cb6ce0f950178ca39d9805772342e9", "swap"],
      [175221, "0x9d83cead0a912aa36af577a1c0a28c2449ceb5df3b14ecac13634529202da35d", "swap"],
      [175225, "0x4aaddff6d1596c7849a0bce6a1cbef6858fc504cc51df96cbd45da0118d7975f", "payment"],
      [175226, "0x3e85af81e1cbc9a2dd864452ad2b089cf453a89dd586422bb27ea7d78b0c09de", "payment"],
      [175227, "0x639bd31d78e539787943fad2d7a091c78dc62c30943807923a0086259c64ad17", "payment"],
      [175228, "0xc4a31f6cb239675b920ac3339c14f77f9376b729bd8ec89a8d4da9497d1af7d5", "payment"],
      [175231, "0xc8b14952d803c1f8862bbef6064e746895bbf7985f1c8ff1799a0424f5269d5f", "payment"],
      [175232, "0xe53fdae2d9c8633a3590676592856700c9dfcf1aa0f3b35ff086bdade5ba0f7c", "payment"],
      [175234, "0xeddd911fa2da2d1690819619058211e0512f6e58e3b95e0a1150dfd947b7eb97", "payment"],
      [175235, "0x6c0adb60ca01446b6e565a68c2c04edd28fc9652e624223507195e29f14e7443", "payment"],
      [175236, "0xdc249de3dc502b440434874885346a048ec87f7b16c0d3c989e5832e9638b824", "payment"],
      [175237, "0xb6ae17944186e7acdff6530287ce3a1dc5b5c9a37d7182b78551dd4eb671ba45", "payment"],
      [175243, "0x565ab0dd75092ceb2d16f465234ca1bfeffb578630f20e53ac1c683630156d51", "payment"],
      [175248, "0x09a8520051904b9623ff0b7517d22e6886148be49c248059082a7a153a3bb368", "payment"],
      [175300, "0xa3e34ab0890e46123aee1d489b2ffba48bba129c15f7a4688384523e6c32ac54", "payment"],
      [175307, "0xfd70160ad9cd6f165faffa580c218c522b297855a82d003dcff40430e477121c", "preview e2e payment"],
      [175309, "0x74009715adddcaf17c0c1efffbe0a493d18f58005993cf7f5ad6b61396e4d640", "preview e2e swap"],
      [175310, "0x2d2a9f71b4311e4b3d9555784b834a329979dd8f461a31155005501b2cafe733", "preview e2e swap"],
      [175352, "0xe4935971c4d19cba75d0b84ed8a4fc9ff5672144bb1a4a614bffa5bdb5c2e03c", "production e2e payment"],
      [175355, "0xa784acc330a3a09837f7b87f2eafd5062341bc3d2265030e1cc0f8551f2f573b", "production e2e swap"],
      [175356, "0x09b34a03f18c20b7b73e472818553bf6bafcd9461cc888e90a10bdd6f895d456", "production e2e swap"],
      [175384, "0x25c2f3fd10803d00e7c1d8765f592bc910f1ec7be3c7d18755d8f4e074f48b50", "last production web smoke test"],
    ] as const
  ).map(([n, h, l]): [string, number, Hex, string] => ["falcon-sponsored", n, h, l]),
  ["lean-first", 179088, "0x0a5417d58e57db7bc6f8e3057b597c7cf5a8dedbfea910de7d10f5e53030969b", "faucet funds leanSPHINCS"],
  ["lean-first", 179093, "0x5a5c0a8311d1f48fec37621ae02a6b9d52cf19979ebd3e0a4b05408022e1f5ad", "leanSPHINCS first payment"],
  ["lean-first", 179095, "0x1c83da3282ace1b54dc81da0b51a4b1c0c4fa4047fb003000131ab17074f622e", "standalone Falcon first payment"],
  ["phase-2", 180302, "0x99b5c54aab9780f2da431771dafffbe3ead13b86bc0685689255ea9aab4c8d03", "faucet funds wallet"],
  ["phase-2", 180308, "0xbfb794336dc92c521ed221dc0a4ba984b47dd8b2ffe22abd1914193f647c0435", "activation and 0.001 ETH payment"],
  ["phase-2", 180317, "0x7b9647a3a8c6942b17d4faeb96269c5d9546763a6ebe4930d81dd664fa1a0b65", "restored wallet pays 0.0001 ETH"],
  ["phase-2", 180319, "0x231abcf09bc69918f57f243cf3bdb338bb9848f7c5ca33a9479cda02d4fe5b5a", "swap 0.001 ETH to USDC"],
  ["phase-2", 180321, "0x026c98728bcc5fae56a38ad0ea279b0dfb3ba39afec4a52172df4ff2359a50bf", "swap 0.1 USDC to ETH via Permit2"],
  ["phase-2", 180340, "0xbaa3d335a843def56a91d44aab23514f5273f6157487707afd99d384bc6670b8", "key rotation"],
  ["phase-2", 180342, "0xb89a86952968300f53ca43c5074e538060454221a5dc2ac7a350f978e29edd26", "payment with rotated key"],
  ["phase-2", 180370, "0xcefd2a1c29c3525673d273a89c10a237268e182062d0ef5c8a796cdc376a3050", "expired swap, atomic rollback"],
  ["phase-2", 180372, "0x50e49a2bf7cf6239019ae90f5f40836774add21ae95277d82fd09492b467ac16", "sponsored USDC transfer"],
];

// Wallet balance, nonce and USDC deltas per Phase 2 receipt: [block, nonce before, net ETH excluding fee, net USDC units].
// Mirrors scripts/verify-lean-receipts.ts and scripts/verify-lean-execution.ts.
const PHASE2_DELTAS: [number, number, bigint, bigint][] = [
  [180302, 0, 6n * 10n ** 18n, 0n],
  [180308, 0, -(10n ** 15n), 0n],
  [180317, 2, -(10n ** 14n), 0n],
  [180319, 3, -(10n ** 15n), 3015733n],
  [180321, 4, 32971457739742n, -100000n],
  [180340, 5, 0n, 0n],
  [180342, 6, -(10n ** 14n), 0n],
  [180370, 7, 0n, 0n],
  [180372, 8, 0n, -139034n],
];
const ROTATION = 180340;
const PROOF_WINDOW = [175380, 175389] as const;

const permitAbi = parseAbi(["function allowance(address,address,address) view returns (uint160,uint48,uint48)"]);
const stateViewAbi = parseAbi([
  "function getSlot0(bytes32) view returns (uint160,int24,uint24,uint24)",
  "function getLiquidity(bytes32) view returns (uint128)",
]);
const erc20 = (functionName: "name" | "symbol" | "decimals" | "totalSupply") => encodeFunctionData({ abi: erc20Abi, functionName });
const balanceOf = (owner: string) => encodeFunctionData({ abi: erc20Abi, functionName: "balanceOf", args: [owner as Address] });
const allowance = (owner: string, spender: string) =>
  encodeFunctionData({ abi: erc20Abi, functionName: "allowance", args: [owner as Address, spender as Address] });
const poolId = (p: (typeof deployment.uniswap.pools)[number]) =>
  keccak256(
    encodeAbiParameters(
      [{ type: "address" }, { type: "address" }, { type: "uint24" }, { type: "int24" }, { type: "address" }],
      [p.currency0 as Address, p.currency1 as Address, p.fee, p.tickSpacing, p.hooks as Address],
    ),
  );

// ---------- Archive shape ----------

type Header = Partial<Record<(typeof HEADER_FIELDS)[number], Hex>>;
type Call = { label: string; block: number; to: string; data: Hex; result: Hex };
type Account = { label: string; address: string; balance: Hex; nonce: Hex; codeHash: Hex };
type Archive = {
  format: string;
  source: { rpc: string; client: string; chainId: Hex; snapshot: number };
  genesis: Header;
  head: Header;
  blocks: Record<string, Header & { transactions: Hex[] }>;
  transactions: { group: string; label: string; hash: Hex; raw: Hex; receipt: Record<string, unknown> }[];
  code: Record<string, Hex>;
  accounts: Account[];
  calls: Call[];
  proofWindow: { block: number; transactions: number; leadingClaims: number; starkProofBytes: number; starkProofKeccak: Hex }[];
};

const HEADER_FIELDS = [
  "number", "hash", "parentHash", "sha3Uncles", "miner", "stateRoot", "transactionsRoot", "receiptsRoot", "logsBloom",
  "difficulty", "gasLimit", "gasUsed", "timestamp", "extraData", "mixHash", "nonce", "baseFeePerGas", "withdrawalsRoot",
  "blobGasUsed", "excessBlobGas", "parentBeaconBlockRoot", "requestsHash", "starkProofHash", "blockDepsHash",
] as const;

// Prague header order. Daisugi blocks from 319 add fields this RLP does not cover, so only early blocks recompute.
const quantity = (h: Hex): Hex => {
  const digits = BigInt(h).toString(16);
  return BigInt(h) === 0n ? "0x" : `0x${digits.length % 2 ? "0" : ""}${digits}`;
};
const headerHash = (header: Header) => {
  const b = header as Record<(typeof HEADER_FIELDS)[number], Hex>;
  return keccak256(
    toRlp([
      b.parentHash, b.sha3Uncles, b.miner, b.stateRoot, b.transactionsRoot, b.receiptsRoot, b.logsBloom,
      quantity(b.difficulty), quantity(b.number), quantity(b.gasLimit), quantity(b.gasUsed), quantity(b.timestamp),
      b.extraData, b.mixHash, b.nonce, quantity(b.baseFeePerGas), b.withdrawalsRoot, quantity(b.blobGasUsed),
      quantity(b.excessBlobGas), b.parentBeaconBlockRoot, b.requestsHash,
    ]),
  );
};

// ---------- Fetch (read-only) ----------

const READ_ONLY = new Set([
  "eth_chainId", "web3_clientVersion", "eth_blockNumber", "eth_getBlockByNumber", "eth_getTransactionByHash",
  "eth_getTransactionReceipt", "eth_getBalance", "eth_getTransactionCount", "eth_getCode", "eth_call",
]);

async function read<T = Hex>(method: string, ...params: unknown[]): Promise<T> {
  if (!READ_ONLY.has(method)) throw Error(`refusing non-read method ${method}`);
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(RPC, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        signal: AbortSignal.timeout(30_000),
      });
      const body = await res.json();
      if (body.error) throw Error(`${method}: ${JSON.stringify(body.error)}`);
      return body.result as T;
    } catch (e) {
      if (attempt === 3) throw e;
      await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
    }
  }
}

async function pool<T, R>(items: T[], f: (t: T) => Promise<R>, width = 6): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: width }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await f(items[i]!);
      }
    }),
  );
  return out;
}

const pick = (b: Record<string, unknown>): Header =>
  Object.fromEntries(HEADER_FIELDS.filter((k) => b[k] !== undefined).map((k) => [k, b[k] as Hex]));

type RpcFrame = { mode: Hex; flags: Hex; target?: string; executionGas: Hex; stateGas: Hex; value: Hex; data: Hex };
type RpcSig = { scheme: Hex; signer?: string; msg: Hex; signature: Hex };
type RpcTx = Record<string, any> & { type: Hex; hash: Hex };

// Rebuild the wire bytes from the node's JSON; the archive only keeps them if keccak matches the hash.
function rawFromJson(t: RpcTx): Hex {
  if (t.type === "0x6") {
    const tx: FrameTx = {
      chainId: BigInt(t.chainId),
      nonceKeys: (t.nonceKeys as Hex[]).map(BigInt),
      nonce: BigInt(t.nonce),
      sender: getAddress(t.from),
      frames: (t.frames as RpcFrame[]).map((f) => ({
        mode: Number(f.mode) as 0,
        flags: Number(f.flags),
        target: f.target ? getAddress(f.target) : null,
        limits: { execution: BigInt(f.executionGas), state: BigInt(f.stateGas) },
        value: BigInt(f.value),
        data: f.data,
      })),
      signatures: (t.signatures as RpcSig[]).map((s) => ({
        scheme: Number(s.scheme) as 0,
        signer: s.signer ? getAddress(s.signer) : null,
        msg: s.msg === "0x" ? null : s.msg,
        signature: s.signature,
      })),
      fees: { maxFee: BigInt(t.maxFee), maxPriorityFeePerGas: BigInt(t.maxPriorityFeePerGas) },
    };
    return encodeTx(tx);
  }
  assert.equal(t.type, "0x2", `unsupported tx type ${t.type}`);
  return serializeTransaction(
    {
      type: "eip1559",
      chainId: Number(t.chainId),
      nonce: Number(t.nonce),
      maxFeePerGas: BigInt(t.maxFeePerGas),
      maxPriorityFeePerGas: BigInt(t.maxPriorityFeePerGas),
      gas: BigInt(t.gas),
      to: t.to,
      value: BigInt(t.value),
      data: t.input,
      accessList: t.accessList,
    },
    { r: t.r, s: t.s, yParity: Number(t.yParity) },
  );
}

const trimReceipt = (r: Record<string, any>) => ({
  blockNumber: r.blockNumber,
  blockHash: r.blockHash,
  transactionIndex: r.transactionIndex,
  from: r.from,
  to: r.to,
  contractAddress: r.contractAddress,
  payer: r.payer ?? null,
  status: r.status,
  gasUsed: r.gasUsed,
  cumulativeGasUsed: r.cumulativeGasUsed,
  effectiveGasPrice: r.effectiveGasPrice,
  // Frame logs repeat the top-level logs, so keep only their indexes.
  frameReceipts: r.frameReceipts
    ? (r.frameReceipts as Record<string, any>[]).map((f) => ({
        status: f.status,
        gasUsed: f.gasUsed,
        executionGasUsed: f.executionGasUsed,
        stateGasUsed: f.stateGasUsed,
        logIndexes: (f.logs as { logIndex: Hex }[]).map((l) => l.logIndex),
      }))
    : null,
  logs: (r.logs as Record<string, unknown>[]).map((l) => ({ logIndex: l.logIndex, address: l.address, topics: l.topics, data: l.data })),
});

async function build(): Promise<Archive> {
  const [chainId, client, headNumber] = await Promise.all([read("eth_chainId"), read<string>("web3_clientVersion"), read("eth_blockNumber")]);
  assert.equal(BigInt(chainId), daisugi.chainId, "wrong chain");
  assert(Number(headNumber) >= SNAPSHOT, `RPC head ${Number(headNumber)} is below snapshot ${SNAPSHOT}`);
  const block = (n: number, full = false) => read<Record<string, any>>("eth_getBlockByNumber", toHex(n), full);
  const [genesis, head] = await Promise.all([block(0), block(SNAPSHOT)]);
  assert.equal(genesis.hash, daisugi.genesis, "genesis mismatch");

  const transactions = await pool(TXS, async ([group, n, hash, label]) => {
    const [t, r] = await Promise.all([read<RpcTx>("eth_getTransactionByHash", hash), read<Record<string, any>>("eth_getTransactionReceipt", hash)]);
    assert(t && r, `missing ${hash}`);
    assert.equal(Number(r.blockNumber), n, `${hash} block`);
    const raw = rawFromJson(t);
    assert.equal(keccak256(raw), hash, `re-encoded ${hash} does not hash back`);
    return { group, label, hash, raw, receipt: trimReceipt(r) };
  });

  const heights = [...new Set([...TXS.map(([, n]) => n), ...range(PROOF_WINDOW[0] - 1, PROOF_WINDOW[1])])].sort((a, b) => a - b);
  const blockList = await pool(heights, async (n) => {
    const b = await block(n);
    return [String(n), { ...pick(b), transactions: b.transactions as Hex[] }] as [string, Header & { transactions: Hex[] }];
  });

  const proofWindow = await pool(range(...PROOF_WINDOW), async (n) => {
    const b = await block(n, true);
    const proof = (b.starkProof as Hex | undefined) ?? "0x";
    const leading = (b.transactions as RpcTx[]).filter((t) => {
      const f = (t.frames as RpcFrame[] | undefined)?.[0];
      return f && Number(f.mode) === 4 && f.data.length === 2 + 192 && BigInt(f.data.slice(0, 66)) === 16n;
    }).length;
    return { block: n, transactions: b.transactions.length, leadingClaims: leading, starkProofBytes: (proof.length - 2) / 2, starkProofKeccak: keccak256(proof) };
  });

  // Public contracts and accounts, read at SNAPSHOT.
  const u = deployment.uniswap;
  const named: [string, string][] = [
    ["CREATE2 deployer", CREATE2_DEPLOYER],
    ["leanSPHINCS verifier", LEAN_VERIFIER],
    ["Falcon verifier", deployment.verifier],
    ["Falcon key converter", deployment.keyConverter],
    ["MockUSDC", deployment.usdc],
    ["tEUR", deployment.tokens[0]!.address],
    ["Falcon demo account", deployment.account],
    ["sponsor EOA", deployment.sponsor],
    ["Uniswap v4 PoolManager", u.poolManager],
    ["Uniswap v4 PositionManager", u.positionManager],
    ["Uniswap UniversalRouter", u.universalRouter],
    ["Uniswap v4 Quoter", u.quoter],
    ["Uniswap v4 StateView", u.stateView],
    ["Permit2", u.permit2],
    ["Phase 2 lean wallet", LEAN_WALLET],
    ["earlier lean account, Phase 2 recipient", LEAN_RECIPIENT],
    ["devnet faucet EOA", FAUCET],
  ];
  const seen = new Set(named.map(([, a]) => a.toLowerCase()));
  for (const t of transactions)
    for (const a of [t.receipt.from, t.receipt.to, t.receipt.payer] as (string | null)[])
      if (a && !seen.has(a.toLowerCase())) {
        seen.add(a.toLowerCase());
        named.push([`${t.group} participant`, a]);
      }
  const tag = toHex(SNAPSHOT);
  const code: Record<string, Hex> = {};
  const accounts = await pool(named, async ([label, address]) => {
    const [balance, nonce, bytecode] = await Promise.all([
      read("eth_getBalance", address, tag),
      read("eth_getTransactionCount", address, tag),
      read("eth_getCode", address, tag),
    ]);
    const codeHash = keccak256(bytecode);
    if (bytecode !== "0x") code[codeHash] = bytecode;
    return { label, address: address.toLowerCase(), balance, nonce, codeHash };
  });

  const callSpecs: Omit<Call, "result">[] = [];
  const add = (label: string, block: number, to: string, data: Hex) => callSpecs.push({ label, block, to: to.toLowerCase(), data });
  for (const [sym, token] of [["USDC", deployment.usdc], ["tEUR", deployment.tokens[0]!.address]] as const) {
    for (const f of ["name", "symbol", "decimals", "totalSupply"] as const) add(`${sym} ${f}()`, SNAPSHOT, token, erc20(f));
    for (const a of accounts) add(`${sym} balanceOf(${a.label})`, SNAPSHOT, token, balanceOf(a.address));
  }
  add("lean wallet publicKey()", SNAPSHOT, LEAN_WALLET, PUBLIC_KEY);
  add("lean wallet verifier()", SNAPSHOT, LEAN_WALLET, VERIFIER);
  add("Falcon demo account verifier()", SNAPSHOT, deployment.account, VERIFIER);
  for (const p of u.pools) {
    const id = poolId(p);
    add(`StateView getSlot0(${id})`, SNAPSHOT, u.stateView, encodeFunctionData({ abi: stateViewAbi, functionName: "getSlot0", args: [id] }));
    add(`StateView getLiquidity(${id})`, SNAPSHOT, u.stateView, encodeFunctionData({ abi: stateViewAbi, functionName: "getLiquidity", args: [id] }));
  }
  // The atomic-vs-independent allowance series from docs/research/daisugi-evidence.md.
  for (const n of [175165, 175166, 175167, 175172, 175384])
    add("tEUR allowance(Falcon demo account, test spender)", n, deployment.tokens[0]!.address, allowance(deployment.account, TEST_SPENDER));
  // Rotation: publicKey() either side of the rotation block.
  for (const n of [ROTATION - 1, ROTATION]) add("lean wallet publicKey()", n, LEAN_WALLET, PUBLIC_KEY);
  // Rollback at 180370: both approvals unchanged across the expired swap.
  for (const n of [180369, 180370]) {
    add("USDC allowance(lean wallet, Permit2)", n, deployment.usdc, allowance(LEAN_WALLET, u.permit2));
    add(
      "Permit2 allowance(lean wallet, USDC, UniversalRouter)",
      n,
      u.permit2,
      encodeFunctionData({ abi: permitAbi, functionName: "allowance", args: [LEAN_WALLET, deployment.usdc as Address, u.universalRouter as Address] }),
    );
  }
  // Wallet USDC either side of each Phase 2 receipt; ETH and nonce live in snapshots below.
  for (const [n] of PHASE2_DELTAS) for (const h of [n - 1, n]) add("USDC balanceOf(lean wallet)", h, deployment.usdc, balanceOf(LEAN_WALLET));
  const calls = await pool(callSpecs, async (c) => ({ ...c, result: await read("eth_call", { to: c.to, data: c.data }, toHex(c.block)) }));

  // Historical balances, nonces and code hashes. Stored as zero-argument pseudo-calls so one list covers all reads.
  const stateSpecs: [string, number, string][] = [];
  for (const [n] of PHASE2_DELTAS) for (const h of [n - 1, n]) stateSpecs.push(["lean wallet", h, LEAN_WALLET], ["lean recipient", h, LEAN_RECIPIENT]);
  for (const t of transactions)
    if (t.group === "falcon-sponsored")
      for (const h of [Number(t.receipt.blockNumber) - 1, Number(t.receipt.blockNumber)]) stateSpecs.push(["sponsor EOA", h, deployment.sponsor]);
  const unique = [...new Map(stateSpecs.map((s) => [`${s[1]}:${s[2].toLowerCase()}`, s])).values()];
  const state = await pool(unique, async ([label, n, address]) => {
    const t = toHex(n);
    const [balance, nonce, c] = await Promise.all([read("eth_getBalance", address, t), read("eth_getTransactionCount", address, t), read("eth_getCode", address, t)]);
    if (c !== "0x") code[keccak256(c)] = c;
    return [
      { label: `${label} eth_getBalance`, block: n, to: address.toLowerCase(), data: "0x" as Hex, result: balance },
      { label: `${label} eth_getTransactionCount`, block: n, to: address.toLowerCase(), data: "0x" as Hex, result: nonce },
      { label: `${label} codeHash`, block: n, to: address.toLowerCase(), data: "0x" as Hex, result: keccak256(c) },
    ];
  });

  const sortCalls = (a: Call, b: Call) => a.block - b.block || a.to.localeCompare(b.to) || a.label.localeCompare(b.label) || a.data.localeCompare(b.data);
  return {
    format: FORMAT,
    source: { rpc: RPC, client, chainId, snapshot: SNAPSHOT },
    genesis: pick(genesis),
    head: pick(head),
    blocks: Object.fromEntries(blockList),
    transactions,
    code: Object.fromEntries(Object.entries(code).sort(([a], [b]) => a.localeCompare(b))),
    accounts,
    calls: [...calls, ...state.flat()].sort(sortCalls),
    proofWindow,
  };
}

function range(from: number, to: number) {
  return Array.from({ length: to - from + 1 }, (_, i) => from + i);
}

// ---------- Offline verification ----------

function verify(text: string) {
  const sha = createHash("sha256").update(text).digest("hex");
  assert.equal(readFileSync(sumPath, "utf8").split(/\s+/)[0], sha, "archive.json sha256 mismatch");
  const a = JSON.parse(text) as Archive;
  assert.equal(a.format, FORMAT);
  assert.equal(BigInt(a.source.chainId), daisugi.chainId);
  assert.equal(Number(a.head.number), a.source.snapshot);

  // Genesis predates the header extension, so its hash recomputes from its fields.
  assert.equal(a.genesis.hash, daisugi.genesis);
  assert.equal(headerHash(a.genesis), a.genesis.hash, "genesis header does not hash to its recorded hash");

  // Consecutive archived blocks link by parentHash.
  const heights = Object.keys(a.blocks).map(Number).sort((x, y) => x - y);
  let links = 0;
  for (const n of heights) {
    const b = a.blocks[String(n)]!;
    assert.equal(Number(b.number), n);
    const next = a.blocks[String(n + 1)];
    if (next) {
      assert.equal(next.parentHash, b.hash, `parent link ${n} -> ${n + 1}`);
      links++;
    }
  }

  // Every transaction: wire bytes hash to the id, decode consistently, and sit in the archived block.
  const byBlock = new Map<number, (typeof a.transactions)[number]>();
  for (const t of a.transactions) {
    assert.equal(keccak256(t.raw), t.hash, `${t.hash} raw bytes`);
    const r = t.receipt as Record<string, any>;
    const b = a.blocks[String(Number(r.blockNumber))];
    assert(b, `${t.hash} block missing`);
    assert.equal(r.blockHash, b.hash, `${t.hash} receipt block hash`);
    assert.equal(b.transactions[Number(r.transactionIndex)], t.hash, `${t.hash} not at its index`);
    if (t.raw.startsWith("0x06")) {
      const tx = decodeTx(t.raw);
      assert.equal(tx.chainId, daisugi.chainId);
      assert.equal(tx.sender.toLowerCase(), r.from.toLowerCase());
      assert.equal((r.frameReceipts as unknown[]).length, tx.frames.length, `${t.hash} frame count`);
    }
    byBlock.set(Number(r.blockNumber), t);
  }

  // Bytecode hashes match the pins the wallet and deployment already carry.
  for (const [h, c] of Object.entries(a.code)) assert.equal(keccak256(c), h, `code ${h}`);
  const account = (addr: string) => a.accounts.find((x) => x.address === addr.toLowerCase())!;
  assert.equal(account(CREATE2_DEPLOYER).codeHash, daisugiLean.deployerHash);
  assert.equal(account(LEAN_VERIFIER).codeHash, daisugiLean.verifierHash);
  assert.equal(account(deployment.account).codeHash, deployment.accountCodeHash);
  for (const x of a.accounts) if (x.codeHash !== keccak256("0x")) assert(a.code[x.codeHash], `code for ${x.label}`);

  // Historical reads reproduce the published findings.
  const call = (label: string, block: number) => {
    const c = a.calls.filter((x) => x.label === label && x.block === block);
    assert.equal(c.length, 1, `${label} at ${block}`);
    return c[0]!.result;
  };
  assert.deepEqual(
    [175165, 175166, 175167, 175172, 175384].map((n) => BigInt(call("tEUR allowance(Falcon demo account, test spender)", n))),
    [0n, 0n, 222n, 222n, 222n],
  );
  assert.notEqual(call("lean wallet publicKey()", ROTATION - 1), call("lean wallet publicKey()", ROTATION));
  for (const l of ["USDC allowance(lean wallet, Permit2)", "Permit2 allowance(lean wallet, USDC, UniversalRouter)"])
    assert.equal(call(l, 180369), call(l, 180370), `${l} changed across the rollback`);
  for (const [n, nonce, eth, usdc] of PHASE2_DELTAS) {
    const r = byBlock.get(n)!.receipt as Record<string, any>;
    const fee = r.payer?.toLowerCase() === LEAN_WALLET ? BigInt(r.gasUsed) * BigInt(r.effectiveGasPrice) : 0n;
    const bal = (h: number) => BigInt(call("lean wallet eth_getBalance", h));
    assert.equal(Number(call("lean wallet eth_getTransactionCount", n - 1)), nonce, `nonce before ${n}`);
    assert.equal(bal(n) - bal(n - 1) + fee, eth, `ETH delta at ${n}`);
    assert.equal(BigInt(call("USDC balanceOf(lean wallet)", n)) - BigInt(call("USDC balanceOf(lean wallet)", n - 1)), usdc, `USDC delta at ${n}`);
    if (eth < 0n && usdc === 0n && n !== ROTATION) {
      const got = (h: number) => BigInt(call("lean recipient eth_getBalance", h));
      assert.equal(got(n) - got(n - 1), -eth, `recipient credit at ${n}`);
    }
  }
  // Sponsor ETH spent equals receipt gas times price for every sponsored Falcon receipt.
  let sponsored = 0;
  for (const t of a.transactions.filter((t) => t.group === "falcon-sponsored")) {
    const r = t.receipt as Record<string, any>;
    const n = Number(r.blockNumber);
    const bal = (h: number) => BigInt(call("sponsor EOA eth_getBalance", h));
    assert.equal(r.payer.toLowerCase(), deployment.sponsor.toLowerCase());
    assert.equal(bal(n - 1) - bal(n), BigInt(r.gasUsed) * BigInt(r.effectiveGasPrice), `sponsor debit at ${n}`);
    sponsored++;
  }
  assert.equal(sponsored, 33);

  console.log(
    `archive OK  sha256 ${sha}\n` +
      `  chain ${BigInt(a.source.chainId)}  genesis recomputed  head ${Number(a.head.number)} ${a.head.hash}\n` +
      `  ${a.transactions.length} transactions re-hashed from raw bytes, ${Object.keys(a.blocks).length} blocks, ${links} parent links\n` +
      `  ${Object.keys(a.code).length} bytecodes, ${a.accounts.length} accounts, ${a.calls.length} historical reads\n` +
      `  ${PHASE2_DELTAS.length} Phase 2 balance deltas and ${sponsored} sponsor debits reproduced`,
  );
}

// One line per record: small enough to keep, still diffable line by line.
function serialize(a: Archive) {
  const body = Object.entries(a).map(([key, value]) => {
    const inner = Array.isArray(value)
      ? value.map((v) => JSON.stringify(v))
      : typeof value === "object" && key !== "source" && key !== "genesis" && key !== "head"
        ? Object.entries(value).map(([k, v]) => `${JSON.stringify(k)}:${JSON.stringify(v)}`)
        : null;
    if (!inner) return `${JSON.stringify(key)}:${JSON.stringify(value)}`;
    const [open, close] = Array.isArray(value) ? ["[", "]"] : ["{", "}"];
    return `${JSON.stringify(key)}:${open}\n${inner.join(",\n")}\n${close}`;
  });
  return `{\n${body.join(",\n")}\n}\n`;
}

if (process.argv.includes("--fetch")) {
  const archive = await build();
  const text = serialize(archive);
  mkdirSync(dir, { recursive: true });
  writeFileSync(archivePath, text);
  writeFileSync(sumPath, `${createHash("sha256").update(text).digest("hex")}  archive.json\n`);
}
verify(readFileSync(archivePath, "utf8"));
