// Deploys everything Qrypt needs on the Hegotá network in packages/protocol/src/networks.json (pnpm set-network picks it)
// from the deployer EOA with plain type-2 transactions: the Arachnid CREATE2 deployer if the chain lacks it, test USDC,
// tEUR, Permit2, Uniswap v4 (PoolManager, PositionManager, UniversalRouter, V4Quoter, StateView) and the USDC/tEUR and
// ETH/USDC pools with liquidity. It writes the network's deployment file and deployments/current.json. Every step checks
// the chain first, so reruns skip what exists.
//   pnpm deploy:hegota                 funding checklist, then deploy, seed, write the manifest and verify it
//   pnpm deploy:hegota --funding       the checklist only: sends nothing, and needs no compiled contracts
//   pnpm deploy:hegota --verify        read-only check of what the manifest names: no keys, no transactions, no writes
//   pnpm deploy:hegota --swap          deploy, then also swap 10 USDC for tEUR through the Universal Router
//   --deployer-key PATH  --sponsor-key PATH  --onboard-key PATH     key files (default .qpay/hegota-<role>.key)
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  createPublicClient, encodeDeployData, encodeFunctionData, erc20Abi, formatEther, getContractAddress, http, keccak256, maxUint160,
  maxUint256, parseAbi, parseEther, parseUnits, type Abi, type Address, type Hex,
} from "viem";
import {
  NATIVE, PERMIT2, abis, encodeMint, encodeSwapExactIn, fullRangeLiquidity, fullRangeTicks, poolId, poolKey, priceFromSqrt,
  sqrtPriceX96, type PoolKey, type UniswapDeployment,
} from "../app/src/lib/uniswap-v4.ts";
import { network } from "../packages/protocol/src/networks.ts";
import { CREATE2_DEPLOYER, ZERO_SALT, call, ensureCreate2Deployer, forgeBytecode, hasCreate2Deployer, place } from "./lib/hegota-deploy.ts";
import { chain, checkLive, eoa, net, read, useKeyFile } from "./lib/hegota-live.ts";

const ROOT = resolve(import.meta.dirname, "..");
const MANIFEST = resolve(ROOT, network.deploymentFile);
const CURRENT = resolve(ROOT, "deployments/current.json");
function options() {
  const { values } = parseArgs({
    options: {
      funding: { type: "boolean" }, verify: { type: "boolean" }, swap: { type: "boolean" },
      "deployer-key": { type: "string" }, "sponsor-key": { type: "string" }, "onboard-key": { type: "string" },
    },
  });
  if ([values.funding, values.verify, values.swap].filter(Boolean).length > 1) throw Error("pass one of --funding, --verify and --swap");
  return values;
}
const args = (() => {
  try {
    return options();
  } catch (e) {
    console.error(`deploy-hegota: ${(e as Error).message}`);
    process.exit(1);
  }
})();
for (const role of ["deployer", "sponsor", "onboard"] as const) if (args[`${role}-key`]) useKeyFile(role, args[`${role}-key`]!);
const USDC_PER_ETH = 3000n * 10n ** 6n;
const ETH_IN_POOL = parseEther("1");
const UNSUBSCRIBE_GAS_LIMIT = 300_000n;
const ZERO32 = `0x${"00".repeat(32)}` as Hex;
const TEST_EURO = { name: "Test Euro", symbol: "tEUR", decimals: 6 };
const mintAbi = parseAbi(["function mint(address to, uint256 amount)"]);

const pub = createPublicClient({ chain, transport: http(net.rpc) });
const hasCode = async (a: Address) => (await read<Hex>("eth_getCode", a, "latest")) !== "0x";

function artifact(path: string, root = resolve(ROOT, "node_modules/@uniswap")): { abi: Abi; bytecode: Hex } {
  const json = JSON.parse(readFileSync(resolve(root, path), "utf8"));
  return { abi: json.abi, bytecode: (typeof json.bytecode === "string" ? json.bytecode : json.bytecode.object) as Hex };
}
const initcodeOf = (art: { abi: Abi; bytecode: Hex }, args: unknown[]) =>
  art.abi.some((x) => x.type === "constructor") ? encodeDeployData({ abi: art.abi, bytecode: art.bytecode, args }) : art.bytecode;

const UNI = {
  positionManager: artifact("v4-periphery/foundry-out/PositionManager.sol/PositionManager.json"),
  quoter: artifact("v4-periphery/foundry-out/V4Quoter.sol/V4Quoter.json"),
  stateView: artifact("v4-periphery/foundry-out/StateView.sol/StateView.json"),
  universalRouter: artifact("universal-router/artifacts/contracts/UniversalRouter.sol/UniversalRouter.json"),
};
/** The compiled test tokens. `pnpm build:contracts` writes them; a clean checkout has none. */
const contractsBuilt = existsSync(resolve(ROOT, "contracts/out/MockUSDC.sol/MockUSDC.json"));
const mock = (file: string) => {
  if (!contractsBuilt) throw Error("The test tokens are not compiled. Run: pnpm build:contracts");
  const json = JSON.parse(readFileSync(resolve(ROOT, "contracts/out", `${file}.sol`, `${file}.json`), "utf8"));
  return { abi: json.abi as Abi, bytecode: forgeBytecode(resolve(ROOT, "contracts"), `${file}.sol`) };
};

/** `salt || initcode` of Permit2's mainnet deployment through the same CREATE2 deployer (tx 0xf2f1fe96…d377). */
const PERMIT2_INPUT = readFileSync(resolve(ROOT, "scripts/lib/permit2-mainnet-create2.hex"), "utf8").trim() as Hex;

const ARTIFACT_POOL_MANAGER = artifact("v4-core/out/PoolManager.sol/PoolManager.json");

type Step = { name: string; label: string; initcode: Hex; salt: Hex; address: Address };
const step = (name: string, label: string, initcode: Hex, salt: Hex = ZERO_SALT): Step => ({
  name, label, initcode, salt, address: getContractAddress({ opcode: "CREATE2", from: CREATE2_DEPLOYER, salt, bytecode: initcode }),
});

/** Every contract in deployment order. Addresses are CREATE2 results, so they are known before anything is sent. */
function layout(deployer: Address) {
  const usdc = step("usdc", "MockUSDC", initcodeOf(mock("MockUSDC"), []));
  const tEUR = step("tEUR", "tEUR", initcodeOf(mock("MockToken"), [TEST_EURO.name, TEST_EURO.symbol, TEST_EURO.decimals]));
  const permit2 = step("permit2", "Permit2", `0x${PERMIT2_INPUT.slice(66)}`, `0x${PERMIT2_INPUT.slice(2, 66)}`);
  if (permit2.address.toLowerCase() !== PERMIT2.toLowerCase()) throw Error(`Permit2 replay lands at ${permit2.address}, not ${PERMIT2}`);
  // The deployer owns the PoolManager (its constructor argument), so another deployer key means another address.
  const poolManager = step("poolManager", "PoolManager", initcodeOf(ARTIFACT_POOL_MANAGER, [deployer]));
  const positionManager = step("positionManager", "PositionManager", initcodeOf(UNI.positionManager, [poolManager.address, PERMIT2, UNSUBSCRIBE_GAS_LIMIT, NATIVE, NATIVE]));
  const universalRouter = step(
    "universalRouter",
    "UniversalRouter",
    initcodeOf(UNI.universalRouter, [
      {
        permit2: PERMIT2, weth9: NATIVE, v2Factory: NATIVE, v3Factory: NATIVE, pairInitCodeHash: ZERO32, poolInitCodeHash: ZERO32,
        v4PoolManager: poolManager.address, v3NFTPositionManager: NATIVE, v4PositionManager: positionManager.address, spokePool: NATIVE,
      },
    ]),
  );
  const quoter = step("quoter", "V4Quoter", initcodeOf(UNI.quoter, [poolManager.address]));
  const stateView = step("stateView", "StateView", initcodeOf(UNI.stateView, [poolManager.address]));
  return [usdc, tEUR, permit2, poolManager, positionManager, universalRouter, quoter, stateView];
}

async function deployAll() {
  const out: Record<string, Address> = {};
  for (const s of layout(eoa("deployer").account.address)) out[s.name] = await place(s.initcode, s.salt, s.label);
  const { usdc, tEUR, poolManager, positionManager, universalRouter, quoter, stateView } = out;
  return { usdc, tEUR, poolManager, positionManager, universalRouter, quoter, stateView };
}

type Deployed = Awaited<ReturnType<typeof deployAll>>;

const poolState = async (d: Deployed, key: PoolKey) => {
  const id = poolId(key);
  const [sqrtP] = await pub.readContract({ address: d.stateView, abi: abis.stateView, functionName: "getSlot0", args: [id] });
  const liquidity = await pub.readContract({ address: d.stateView, abi: abis.stateView, functionName: "getLiquidity", args: [id] });
  return { sqrtP, liquidity };
};

// Each pool is priced as "`amountB` of B is worth `amountA` of A" and seeded with exactly those amounts.
const poolSpecs = (usdc: Address, tEUR: Address) => [
  { label: "USDC/tEUR 0.05%", a: tEUR, b: usdc, amountA: parseUnits("1000000", 6), amountB: parseUnits("1080000", 6), fee: 500, tickSpacing: 10 },
  { label: "ETH/USDC 0.30%", a: NATIVE, b: usdc, amountA: ETH_IN_POOL, amountB: (ETH_IN_POOL * USDC_PER_ETH) / 10n ** 18n, fee: 3000, tickSpacing: 60 },
];

async function seedPools(d: Deployed) {
  const deployer = eoa("deployer").account.address;
  const specs = poolSpecs(d.usdc, d.tEUR);
  const keys: PoolKey[] = [];
  for (const p of specs) {
    const key = poolKey(p.a, p.b, p.fee, p.tickSpacing);
    keys.push(key);
    const state = await poolState(d, key);
    if (state.sqrtP !== 0n && state.liquidity > 0n) {
      console.log(`pool ${p.label} exists, price ${priceFromSqrt(state.sqrtP)}`);
      continue;
    }
    const aIs0 = key.currency0.toLowerCase() === p.a.toLowerCase();
    const [amount0, amount1] = aIs0 ? [p.amountA, p.amountB] : [p.amountB, p.amountA];
    const sqrtP = sqrtPriceX96(amount1, amount0);
    const { tickLower, tickUpper } = fullRangeTicks(key.tickSpacing);
    for (const [currency, amount] of [[key.currency0, amount0], [key.currency1, amount1]] as const) {
      if (currency === NATIVE) continue;
      const balance = await pub.readContract({ address: currency, abi: erc20Abi, functionName: "balanceOf", args: [deployer] });
      if (balance < amount) await call(currency, encodeFunctionData({ abi: mintAbi, functionName: "mint", args: [deployer, amount - balance] }), `mint ${currency}`);
      await approve(currency, d.positionManager, amount);
    }
    const init = encodeFunctionData({ abi: abis.positionManager, functionName: "initializePool", args: [key, sqrtP] });
    const deadline = BigInt(Math.floor(Date.now() / 1000) + 3600);
    const mint = encodeMint({
      key, tickLower, tickUpper, liquidity: fullRangeLiquidity(sqrtP, amount0, amount1), amount0Max: amount0, amount1Max: amount1, owner: deployer, deadline,
    });
    // initializePool is a no-op returning the max tick if the pool already exists, so a half-finished earlier run is safe.
    const multicall = encodeFunctionData({ abi: abis.positionManager, functionName: "multicall", args: [[init, mint]] });
    await call(d.positionManager, multicall, `seed ${p.label}`, { value: key.currency0 === NATIVE ? amount0 : 0n, fallbackGas: 12_000_000n });
    const after = await poolState(d, key);
    console.log(`pool ${p.label} seeded at price ${priceFromSqrt(after.sqrtP)} liquidity ${after.liquidity}`);
  }
  return keys;
}

/** token -> Permit2 (max) and Permit2 -> spender, each only if the current allowance is short. */
async function approve(token: Address, spender: Address, amount: bigint) {
  const deployer = eoa("deployer").account.address;
  const erc = await pub.readContract({ address: token, abi: erc20Abi, functionName: "allowance", args: [deployer, PERMIT2] });
  if (erc < amount) await call(token, encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [PERMIT2, maxUint256] }), `approve ${token} to Permit2`);
  const [granted, expiration] = await pub.readContract({ address: PERMIT2, abi: abis.permit2, functionName: "allowance", args: [deployer, token, spender] });
  if (granted < amount || expiration < Math.floor(Date.now() / 1000) + 600)
    await call(PERMIT2, encodeFunctionData({ abi: abis.permit2, functionName: "approve", args: [token, spender, maxUint160, 2 ** 48 - 1] }), `permit2 ${token} to ${spender}`);
}

type Manifest = {
  chainId: number;
  genesisHash: Hex;
  startBlock: number;
  usdc: Address;
  sponsor: Address;
  onboard: Address;
  usdcPerEth: string;
  tokens: (typeof TEST_EURO & { address: Address })[];
  uniswap: UniswapDeployment;
};

/** This network's manifest, or null when there is none or it is from before a relaunch: that chain and its contracts are gone. */
function readManifest(): Manifest | null {
  if (!existsSync(MANIFEST)) return null;
  const manifest = JSON.parse(readFileSync(MANIFEST, "utf8")) as Manifest;
  return manifest.chainId === Number(net.chainId) && manifest.genesisHash === net.genesis ? manifest : null;
}

function writeManifest(d: Deployed, pools: PoolKey[], startBlock: number): Manifest {
  const manifest: Manifest = {
    chainId: Number(net.chainId),
    genesisHash: net.genesis,
    startBlock: readManifest()?.startBlock ?? startBlock,
    usdc: d.usdc,
    sponsor: eoa("sponsor").account.address,
    onboard: eoa("onboard").account.address,
    usdcPerEth: USDC_PER_ETH.toString(),
    tokens: [{ address: d.tEUR, ...TEST_EURO }],
    uniswap: {
      poolManager: d.poolManager, positionManager: d.positionManager, universalRouter: d.universalRouter, quoter: d.quoter,
      stateView: d.stateView, permit2: PERMIT2, pools,
    },
  };
  writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2) + "\n");
  copyFileSync(MANIFEST, CURRENT);
  console.log("written", MANIFEST, "and", CURRENT);
  return manifest;
}

/** Reads the chain for everything the manifest names. The deployer is the PoolManager's owner, so no key is needed. */
async function verify({ usdc, tokens, uniswap: { pools, ...contracts }, sponsor, onboard }: Manifest) {
  const named: Record<string, Address> = { usdc, tEUR: tokens[0].address, ...contracts };
  const problems: string[] = [];
  for (const [name, a] of Object.entries(named)) {
    const present = await hasCode(a);
    if (!present) problems.push(`${name} has no code at ${a}`);
    console.log(`${present ? "code" : "NO CODE"} ${name.padEnd(16)} ${a}`);
  }
  if (problems.length) throw Error(problems.join("; "));

  const owner = await pub.readContract({ address: contracts.poolManager, abi: parseAbi(["function owner() view returns (address)"]), functionName: "owner" });
  console.log(`deployer ${owner} (owns the PoolManager)`);
  if (contractsBuilt) {
    for (const s of layout(owner)) if (named[s.name].toLowerCase() !== s.address.toLowerCase()) problems.push(`${s.label} is ${named[s.name]}, but this source would deploy it at ${s.address}`);
  } else console.log("not compared with this source: run pnpm build:contracts first for that");

  const d = { ...contracts, usdc } as unknown as Deployed;
  for (const key of pools) {
    const s = await poolState(d, key);
    console.log(`pool ${key.currency0}/${key.currency1} fee ${key.fee} price ${priceFromSqrt(s.sqrtP)} liquidity ${s.liquidity}`);
    if (s.sqrtP === 0n || s.liquidity === 0n) problems.push(`pool ${key.currency0}/${key.currency1} is not seeded`);
  }
  if (problems.length) throw Error(problems.join("; "));

  const [eurPool, ethPool] = pools;
  const quote = async (key: PoolKey, zeroForOne: boolean, amount: bigint) =>
    (await pub.simulateContract({ address: contracts.quoter, abi: abis.quoter, functionName: "quoteExactInputSingle", args: [{ poolKey: key, zeroForOne, exactAmount: amount, hookData: "0x" }] })).result;
  const usdcIs1 = eurPool.currency1.toLowerCase() === usdc.toLowerCase();
  const [eur] = await quote(eurPool, !usdcIs1, 10_000_000n);
  console.log(`quote 10 USDC -> ${Number(eur) / 1e6} tEUR`);
  const [usd] = await quote(ethPool, true, parseEther("0.01"));
  console.log(`quote 0.01 ETH -> ${Number(usd) / 1e6} USDC`);
  for (const [name, a] of Object.entries({ sponsor, onboard })) console.log(`${name.padEnd(8)} ${a} has ${eth(BigInt(await read("eth_getBalance", a, "latest")))}`);
}

async function swap(d: Deployed, pools: PoolKey[]) {
  const deployer = eoa("deployer").account.address;
  const eurPool = pools[0];
  const bal = async (t: Address) => pub.readContract({ address: t, abi: erc20Abi, functionName: "balanceOf", args: [deployer] });
  const amountIn = 10_000_000n;
  await approve(d.usdc, d.universalRouter, amountIn);
  const before = { usdc: await bal(d.usdc), tEUR: await bal(d.tEUR), eth: BigInt(await read("eth_getBalance", deployer, "latest")) };
  const zeroForOne = eurPool.currency0.toLowerCase() === d.usdc.toLowerCase();
  const data = encodeSwapExactIn({
    currencyIn: d.usdc, currencyOut: d.tEUR, hops: [{ key: eurPool, zeroForOne }], amountIn, amountOutMinimum: 1n,
    deadline: BigInt(Math.floor(Date.now() / 1000) + 600),
  });
  const r = await call(d.universalRouter, data, "swap 10 USDC -> tEUR", { fallbackGas: 3_000_000n });
  const after = { usdc: await bal(d.usdc), tEUR: await bal(d.tEUR), eth: BigInt(await read("eth_getBalance", deployer, "latest")) };
  console.log(`swap receipt block ${Number(r.blockNumber)} gas ${Number(r.gasUsed)} status ${r.status} tx ${r.transactionHash}`);
  console.log(`USDC ${Number(after.usdc - before.usdc) / 1e6}, tEUR +${Number(after.tEUR - before.tEUR) / 1e6}, ETH ${formatEther(after.eth - before.eth)}`);
}

/** Four days of the default daily budget. The balance is the last bound on what the sponsor can lose, so it stays small. */
const SPONSOR_ETH = parseEther("0.2");
const ONBOARD_ETH = parseEther("1");
/** Rough gas units for one contract deployment and for seeding one pool, state gas included. */
const DEPLOY_GAS = 6_000_000n;
const SEED_GAS = 12_000_000n;

/** What is not on the chain yet, read-only. The pool check needs StateView, so without it both pools are pending. */
async function pending() {
  if (!contractsBuilt) return null;
  const steps = layout(eoa("deployer").account.address);
  const missing: Step[] = [];
  for (const s of steps) if (!(await hasCode(s.address))) missing.push(s);
  const [usdc, tEUR] = steps;
  const stateView = steps.find((s) => s.name === "stateView")!;
  const pools: string[] = [];
  for (const p of poolSpecs(usdc.address, tEUR.address)) {
    const seeded =
      !missing.some((s) => s.name === "stateView" || s.name === "poolManager") &&
      (await poolState({ stateView: stateView.address } as Deployed, poolKey(p.a, p.b, p.fee, p.tickSpacing))).liquidity > 0n;
    if (!seeded) pools.push(p.label);
  }
  return { missing, pools };
}

const eth = (wei: bigint) => `${formatEther(wei)} ETH`;

/** Prints who needs how much test ETH and returns whether the deployer can finish the work. Keys are never printed. */
async function fundingChecklist() {
  const known = await pending();
  if (!known) console.log("\nThe contracts are not compiled, so this assumes nothing is deployed yet. For the exact need: pnpm build:contracts");
  const missing = known?.missing.map((s) => s.label) ?? ["MockUSDC", "tEUR", "Permit2", "PoolManager", "PositionManager", "UniversalRouter", "V4Quoter", "StateView"];
  const pools = known?.pools ?? poolSpecs(NATIVE, NATIVE).map((p) => p.label);
  const arachnid = !(await hasCreate2Deployer());
  const price = BigInt(await read("eth_gasPrice")) * 2n;
  const ethPool = pools.includes("ETH/USDC 0.30%") ? ETH_IN_POOL : 0n;
  const gas = ((BigInt(missing.length) * DEPLOY_GAS + BigInt(pools.length) * SEED_GAS) * price * 125n) / 100n;
  const deployerNeeds = missing.length + pools.length + Number(arachnid) === 0 ? 0n : gas + ethPool + (arachnid ? parseEther("0.01") : 0n);
  const rows = [
    { role: "deployer", needs: deployerNeeds, note: `${missing.length} contracts and ${pools.length} pools to go${arachnid ? ", plus the Arachnid CREATE2 deployer" : ""}${ethPool ? `; ${eth(ETH_IN_POOL)} of it seeds the ETH/USDC pool` : ""}` },
    { role: "sponsor", needs: SPONSOR_ETH, note: "tops up accounts that are short of a fee; the API answers 503 when it is empty. docs/runbook.md lists its limits" },
    { role: "onboard", needs: ONBOARD_ETH, note: "deploys and funds each new account, about 0.003 ETH each" },
  ];
  console.log(`\nFunding checklist for ${network.name} (chain ${net.chainId}). Faucet: ${net.faucet}`);
  let short = false;
  for (const r of rows) {
    const address = eoa(r.role).account.address;
    const balance = BigInt(await read("eth_getBalance", address, "latest"));
    const lack = r.needs > balance ? r.needs - balance : 0n;
    if (r.role === "deployer" && lack > 0n) short = true;
    console.log(`${r.role.padEnd(9)} ${address}  has ${eth(balance)}, wants ${eth(r.needs)}${lack > 0n ? `, send ${eth(lack)}` : ", funded"}`);
    console.log(`          ${r.note}`);
  }
  if (missing.length) console.log(`\nto deploy: ${missing.join(", ")}${pools.length ? `; to seed: ${pools.join(", ")}` : ""}`);
  console.log("");
  return { short };
}

async function main() {
  const tip = await checkLive();
  console.log(`${network.name}: head ${Number(tip.number)}, ${net.rpc}`);
  if (args.verify) {
    const manifest = readManifest();
    if (!manifest) throw Error(`${network.deploymentFile} does not describe ${network.name} (chain ${net.chainId}, genesis ${net.genesis}). Deploy first: pnpm deploy:hegota`);
    return verify(manifest);
  }
  const { short } = await fundingChecklist();
  if (args.funding) return;
  if (short) throw Error("The deployer is short of test ETH. Fund it from the list above and run this again.");
  console.log(`Arachnid CREATE2 deployer: ${await ensureCreate2Deployer()}`);
  const d = await deployAll();
  const pools = await seedPools(d);
  await verify(writeManifest(d, pools, Number(tip.number) - 1));
  if (args.swap) await swap(d, pools);
}

main().catch((err: Error) => {
  console.error(err.message);
  process.exit(1);
});
