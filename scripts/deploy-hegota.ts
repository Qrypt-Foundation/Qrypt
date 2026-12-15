// Deploys Qrypt's test tokens and Uniswap v4 on Hegotá devnet-0 from the deployer EOA (plain type-2 transactions), seeds
// the two pools and writes deployments/705632405.json. Every step checks the chain first, so reruns skip what exists.
//   npx tsx scripts/deploy-hegota.ts            deploy, seed, write the manifest
//   npx tsx scripts/deploy-hegota.ts --verify   also check code, pools and quotes (read-only)
//   npx tsx scripts/deploy-hegota.ts --swap     also swap 10 USDC for tEUR through the Universal Router
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  createPublicClient, encodeDeployData, encodeFunctionData, erc20Abi, formatEther, http, maxUint160, maxUint256, parseAbi,
  parseEther, parseUnits, type Abi, type Address, type Hex,
} from "viem";
import {
  NATIVE, PERMIT2, abis, encodeMint, encodeSwapExactIn, fullRangeLiquidity, fullRangeTicks, poolId, poolKey, priceFromSqrt,
  sqrtPriceX96, type PoolKey, type UniswapDeployment,
} from "../app/src/lib/uniswap-v4.ts";
import { call, forgeBytecode, place } from "./lib/hegota-deploy.ts";
import { chain, checkLive, eoa, net, read } from "./lib/hegota-live.ts";

const ROOT = resolve(import.meta.dirname, "..");
const MANIFEST = resolve(ROOT, "deployments", `${net.chainId}.json`);
const POOL_MANAGER: Address = "0x256a5106Db1Bd7Cc957f982291dE029cAA909156"; // CREATE2 salt 0, owner = deployer, block 3193
/** The PoolManager landed in block 3193, the first Qrypt contract on this chain. */
const START_BLOCK = 3192;
const USDC_PER_ETH = 3000n * 10n ** 6n;
const ETH_IN_POOL = parseEther("1");
const UNSUBSCRIBE_GAS_LIMIT = 300_000n;
const ZERO32 = `0x${"00".repeat(32)}` as Hex;
const TEST_EURO = { name: "Test Euro", symbol: "tEUR", decimals: 6 };
const mintAbi = parseAbi(["function mint(address to, uint256 amount)"]);

const pub = createPublicClient({ chain, transport: http(net.rpc) });
const deployer = eoa("deployer").account.address;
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
const mock = (file: string) => {
  const json = JSON.parse(readFileSync(resolve(ROOT, "contracts/out", `${file}.sol`, `${file}.json`), "utf8"));
  return { abi: json.abi as Abi, bytecode: forgeBytecode(resolve(ROOT, "contracts"), `${file}.sol`) };
};

/** `salt || initcode` of Permit2's mainnet deployment through the same CREATE2 deployer (tx 0xf2f1fe96…d377). */
const PERMIT2_INPUT = readFileSync(resolve(ROOT, "scripts/lib/permit2-mainnet-create2.hex"), "utf8").trim() as Hex;

async function deployAll() {
  const usdc = await place(initcodeOf(mock("MockUSDC"), []), undefined, "MockUSDC");
  const tEUR = await place(initcodeOf(mock("MockToken"), [TEST_EURO.name, TEST_EURO.symbol, TEST_EURO.decimals]), undefined, "tEUR");

  const permit2 = await place(`0x${PERMIT2_INPUT.slice(66)}`, `0x${PERMIT2_INPUT.slice(2, 66)}`, "Permit2");
  if (permit2.toLowerCase() !== PERMIT2.toLowerCase()) throw Error(`Permit2 replay landed at ${permit2}, not ${PERMIT2}`);

  if (!(await hasCode(POOL_MANAGER))) throw Error(`PoolManager is missing at ${POOL_MANAGER}`);
  const positionManager = await place(initcodeOf(UNI.positionManager, [POOL_MANAGER, PERMIT2, UNSUBSCRIBE_GAS_LIMIT, NATIVE, NATIVE]), undefined, "PositionManager");
  const universalRouter = await place(
    initcodeOf(UNI.universalRouter, [
      {
        permit2: PERMIT2, weth9: NATIVE, v2Factory: NATIVE, v3Factory: NATIVE, pairInitCodeHash: ZERO32, poolInitCodeHash: ZERO32,
        v4PoolManager: POOL_MANAGER, v3NFTPositionManager: NATIVE, v4PositionManager: positionManager, spokePool: NATIVE,
      },
    ]),
    undefined,
    "UniversalRouter",
  );
  const quoter = await place(initcodeOf(UNI.quoter, [POOL_MANAGER]), undefined, "V4Quoter");
  const stateView = await place(initcodeOf(UNI.stateView, [POOL_MANAGER]), undefined, "StateView");
  return { usdc, tEUR, poolManager: POOL_MANAGER, positionManager, universalRouter, quoter, stateView };
}

type Deployed = Awaited<ReturnType<typeof deployAll>>;

const poolState = async (d: Deployed, key: PoolKey) => {
  const id = poolId(key);
  const [sqrtP] = await pub.readContract({ address: d.stateView, abi: abis.stateView, functionName: "getSlot0", args: [id] });
  const liquidity = await pub.readContract({ address: d.stateView, abi: abis.stateView, functionName: "getLiquidity", args: [id] });
  return { sqrtP, liquidity };
};

async function seedPools(d: Deployed) {
  // Each pool is priced as "`amountB` of B is worth `amountA` of A" and seeded with exactly those amounts.
  const specs = [
    { label: "USDC/tEUR 0.05%", a: d.tEUR, b: d.usdc, amountA: parseUnits("1000000", 6), amountB: parseUnits("1080000", 6), fee: 500, tickSpacing: 10 },
    { label: "ETH/USDC 0.30%", a: NATIVE, b: d.usdc, amountA: ETH_IN_POOL, amountB: (ETH_IN_POOL * USDC_PER_ETH) / 10n ** 18n, fee: 3000, tickSpacing: 60 },
  ];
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
  const erc = await pub.readContract({ address: token, abi: erc20Abi, functionName: "allowance", args: [deployer, PERMIT2] });
  if (erc < amount) await call(token, encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [PERMIT2, maxUint256] }), `approve ${token} to Permit2`);
  const [granted, expiration] = await pub.readContract({ address: PERMIT2, abi: abis.permit2, functionName: "allowance", args: [deployer, token, spender] });
  if (granted < amount || expiration < Math.floor(Date.now() / 1000) + 600)
    await call(PERMIT2, encodeFunctionData({ abi: abis.permit2, functionName: "approve", args: [token, spender, maxUint160, 2 ** 48 - 1] }), `permit2 ${token} to ${spender}`);
}

function writeManifest(d: Deployed, pools: PoolKey[]) {
  const previous = existsSync(MANIFEST) ? JSON.parse(readFileSync(MANIFEST, "utf8")) : {};
  const uniswap: UniswapDeployment = {
    poolManager: d.poolManager, positionManager: d.positionManager, universalRouter: d.universalRouter, quoter: d.quoter,
    stateView: d.stateView, permit2: PERMIT2, pools,
  };
  // Omitted on purpose: verifier, keyConverter, accountCode, accountCodeHash and account are Daisugi's Falcon account
  // set; Hegotá has no Qrypt account deployment yet.
  const manifest = {
    chainId: Number(net.chainId),
    rpc: net.rpc,
    explorer: net.explorer,
    startBlock: previous.startBlock ?? START_BLOCK,
    usdc: d.usdc,
    sponsor: eoa("sponsor").account.address,
    onboard: eoa("onboard").account.address,
    usdcPerEth: USDC_PER_ETH.toString(),
    tokens: [{ address: d.tEUR, ...TEST_EURO }],
    uniswap,
  };
  writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2) + "\n");
  console.log("written", MANIFEST);
}

async function verify(d: Deployed, pools: PoolKey[]) {
  const all = { ...d, permit2: PERMIT2 };
  for (const [name, a] of Object.entries(all)) console.log(`${(await hasCode(a)) ? "code" : "NO CODE"} ${name.padEnd(16)} ${a}`);
  for (const key of pools) {
    const s = await poolState(d, key);
    console.log(`pool ${key.currency0}/${key.currency1} fee ${key.fee} price ${priceFromSqrt(s.sqrtP)} liquidity ${s.liquidity}`);
    if (s.sqrtP === 0n || s.liquidity === 0n) throw Error("pool not seeded");
  }
  const [eurPool, ethPool] = pools;
  const quote = async (key: PoolKey, zeroForOne: boolean, amount: bigint) =>
    (await pub.simulateContract({ address: d.quoter, abi: abis.quoter, functionName: "quoteExactInputSingle", args: [{ poolKey: key, zeroForOne, exactAmount: amount, hookData: "0x" }] })).result;
  const usdcIs1 = eurPool.currency1.toLowerCase() === d.usdc.toLowerCase();
  const [eur] = await quote(eurPool, !usdcIs1, 10_000_000n);
  console.log(`quote 10 USDC -> ${Number(eur) / 1e6} tEUR`);
  const [usd] = await quote(ethPool, true, parseEther("0.01"));
  console.log(`quote 0.01 ETH -> ${Number(usd) / 1e6} USDC`);
}

async function swap(d: Deployed, pools: PoolKey[]) {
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

async function main() {
  const tip = await checkLive();
  console.log("head", Number(tip.number), "deployer", deployer, formatEther(BigInt(await read("eth_getBalance", deployer, "latest"))), "ETH");
  const d = await deployAll();
  const pools = await seedPools(d);
  writeManifest(d, pools);
  if (process.argv.includes("--verify") || process.argv.includes("--swap")) await verify(d, pools);
  if (process.argv.includes("--swap")) await swap(d, pools);
  for (const n of ["deployer", "onboard", "sponsor"]) console.log(n, eoa(n).account.address, formatEther(BigInt(await read("eth_getBalance", eoa(n).account.address, "latest"))), "ETH");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
