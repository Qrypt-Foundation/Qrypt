// Deploys Uniswap v4 on Daisugi from the official npm artifacts and seeds Qrypt's two pools, all with the deployer's
// own frame transactions. Permit2 goes to its canonical address by replaying its mainnet CREATE2 deployment. Idempotent:
// contracts already deployed are reused, and a pool that already has liquidity is skipped.
//   pnpm deploy:uniswap
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { encodeFunctionData, erc20Abi, maxUint160, maxUint256, parseAbi, parseEther, parseUnits, type Address, type Hex } from "viem";
import { CREATE2_DEPLOYER } from "@qpay/frametx";
import {
  NATIVE,
  PERMIT2,
  abis,
  encodeMint,
  fullRangeLiquidity,
  fullRangeTicks,
  poolId,
  poolKey,
  priceFromSqrt,
  sqrtPriceX96,
  type PoolKey,
  type UniswapDeployment,
} from "../app/src/lib/uniswap-v4.ts";
import { callFrame, connect, deploy, send, type Artifact } from "./lib/chain.ts";
import { ROOT, deploymentPath, loadDeployment } from "./lib/config.ts";

const UNI = resolve(ROOT, "node_modules/@uniswap");
function uniswapArtifact(path: string): Artifact {
  const json = JSON.parse(readFileSync(resolve(UNI, path), "utf8"));
  const bytecode = typeof json.bytecode === "string" ? json.bytecode : json.bytecode.object;
  return { abi: json.abi, bytecode: bytecode as Hex };
}

const ARTIFACTS = {
  poolManager: "v4-core/out/PoolManager.sol/PoolManager.json",
  positionManager: "v4-periphery/foundry-out/PositionManager.sol/PositionManager.json",
  quoter: "v4-periphery/foundry-out/V4Quoter.sol/V4Quoter.json",
  stateView: "v4-periphery/foundry-out/StateView.sol/StateView.json",
  universalRouter: "universal-router/artifacts/contracts/UniversalRouter.sol/UniversalRouter.json",
};

/** `salt || initcode` of Permit2's mainnet deployment through the same CREATE2 deployer (tx 0xf2f1fe96…d377). */
const PERMIT2_CREATE2_INPUT = readFileSync(resolve(ROOT, "scripts/lib/permit2-mainnet-create2.hex"), "utf8").trim() as Hex;
/** PositionManager's gas allowance for subscriber callbacks on unsubscribe; the value Uniswap deploys with. */
const UNSUBSCRIBE_GAS_LIMIT = 300_000n;
const ZERO32 = `0x${"00".repeat(32)}` as Hex;
const mintable = parseAbi(["function mint(address to, uint256 amount)"]);
const ETH_IN_POOL = parseEther("3");

async function main() {
  const ctx = await connect();
  const { client, deployer } = ctx;
  const chainId = Number(ctx.chainId);
  const d = loadDeployment(chainId);
  const tEUR = d.tokens.find((t) => t.symbol === "tEUR");
  if (!tEUR) throw new Error("no tEUR in the deployment; run pnpm setup first");
  const hasCode = async (a?: Address) => !!a && ((await client.getCode({ address: a })) ?? "0x").length > 2;

  if (!(await hasCode(PERMIT2))) {
    await send(ctx, [callFrame(CREATE2_DEPLOYER, PERMIT2_CREATE2_INPUT, 0n, 4_000_000n)], "deploy Permit2");
    if (!(await hasCode(PERMIT2))) throw new Error("Permit2 replay did not land at the canonical address");
  }
  console.log(`${"permit2".padEnd(16)} ${PERMIT2}`);

  const saved: Partial<UniswapDeployment> = { ...d.uniswap };
  const save = () => writeFileSync(deploymentPath(chainId), JSON.stringify({ ...d, uniswap: { pools: [], ...saved } }, null, 2) + "\n");
  const place = async (key: keyof typeof ARTIFACTS, args: unknown[]) => {
    const address = await deploy(ctx, uniswapArtifact(ARTIFACTS[key]), args);
    saved[key] = address as never;
    save();
    console.log(`${key.padEnd(16)} ${address}`);
    return address;
  };
  const poolManager = await place("poolManager", [deployer]);
  const positionManager = await place("positionManager", [poolManager, PERMIT2, UNSUBSCRIBE_GAS_LIMIT, NATIVE, NATIVE]);
  const universalRouter = await place("universalRouter", [
    {
      permit2: PERMIT2,
      weth9: NATIVE,
      v2Factory: NATIVE,
      v3Factory: NATIVE,
      pairInitCodeHash: ZERO32,
      poolInitCodeHash: ZERO32,
      v4PoolManager: poolManager,
      v3NFTPositionManager: NATIVE,
      v4PositionManager: positionManager,
      spokePool: NATIVE, // Across bridging, unused here
    },
  ]);
  const quoter = await place("quoter", [poolManager]);
  const stateView = await place("stateView", [poolManager]);

  // USDC/tEUR is an FX pair: 0.05% fee. ETH/USDC uses the sponsor's own rate so swaps and gas quotes agree.
  const usdcPerEth = BigInt(d.usdcPerEth);
  // Each pool is priced as "`amountB` of B is worth `amountA` of A", and seeded with exactly those amounts.
  interface PoolSpec { label: string; a: Address; b: Address; amountA: bigint; amountB: bigint; fee: number; tickSpacing: number }
  const specs: PoolSpec[] = [
    // 1 tEUR = 1.08 USDC (both 6 decimals): 1M tEUR against 1.08M USDC.
    { label: "USDC/tEUR 0.05%", a: tEUR.address, b: d.usdc, amountA: parseUnits("1000000", 6), amountB: parseUnits("1080000", 6), fee: 500, tickSpacing: 10 },
    { label: "ETH/USDC 0.30%", a: NATIVE, b: d.usdc, amountA: ETH_IN_POOL, amountB: (ETH_IN_POOL * usdcPerEth) / 10n ** 18n, fee: 3000, tickSpacing: 60 },
  ];
  const pools = specs.map((p) => {
    const key: PoolKey = poolKey(p.a, p.b, p.fee, p.tickSpacing);
    const aIs0 = key.currency0.toLowerCase() === p.a.toLowerCase();
    const [amount0, amount1] = aIs0 ? [p.amountA, p.amountB] : [p.amountB, p.amountA];
    // sqrt(currency1 per currency0) = sqrt(amount1 / amount0).
    return { key, label: p.label, amount0, amount1, sqrtP: sqrtPriceX96(amount1, amount0) };
  });

  const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
  for (const pool of pools) {
    const id = poolId(pool.key);
    const [slot0Price] = await client.readContract({ address: stateView, abi: abis.stateView, functionName: "getSlot0", args: [id] });
    const liquidity = await client.readContract({ address: stateView, abi: abis.stateView, functionName: "getLiquidity", args: [id] });
    if (slot0Price !== 0n && liquidity > 0n) {
      console.log(`pool ${pool.label.padEnd(16)} exists, price ${priceFromSqrt(slot0Price)}`);
      continue;
    }
    const { sqrtP, amount0, amount1 } = pool;
    const { tickLower, tickUpper } = fullRangeTicks(pool.key.tickSpacing);
    const init = encodeFunctionDataSafe("initializePool", [pool.key, sqrtP]);
    const mint = encodeMint({
      key: pool.key,
      tickLower,
      tickUpper,
      liquidity: fullRangeLiquidity(sqrtP, amount0, amount1),
      amount0Max: amount0,
      amount1Max: amount1,
      owner: deployer,
      deadline,
    });
    // Mint the test tokens, approve them to Permit2 and Permit2 to the PositionManager, then create and seed the pool:
    // one frame transaction per pool.
    const frames = [];
    for (const [currency, amount] of [[pool.key.currency0, amount0], [pool.key.currency1, amount1]] as const) {
      if (currency === NATIVE) continue;
      frames.push(
        callFrame(currency, encodeFunctionData({ abi: mintable, functionName: "mint", args: [deployer, amount] }), 0n, 100_000n),
        callFrame(currency, encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [PERMIT2, maxUint256] }), 0n, 100_000n),
        callFrame(PERMIT2, encodeFunctionData({ abi: abis.permit2, functionName: "approve", args: [currency, positionManager, maxUint160, 2 ** 48 - 1] }), 0n, 100_000n),
      );
    }
    const value = pool.key.currency0 === NATIVE ? amount0 : 0n;
    frames.push(callFrame(positionManager, encodeFunctionDataSafe("multicall", [[init, mint]]), value, 1_500_000n));
    await send(ctx, frames, `seed ${pool.label}`);
    const [after] = await client.readContract({ address: stateView, abi: abis.stateView, functionName: "getSlot0", args: [id] });
    console.log(`pool ${pool.label.padEnd(16)} seeded at price ${priceFromSqrt(after)} (currency1 per currency0 base unit)`);
  }

  const uniswap: UniswapDeployment = { poolManager, positionManager, universalRouter, quoter, stateView, permit2: PERMIT2, pools: pools.map((p) => p.key) };
  writeFileSync(deploymentPath(chainId), JSON.stringify({ ...loadDeployment(chainId), uniswap }, null, 2) + "\n");
  console.log(`written          ${deploymentPath(chainId)}`);
}

const encodeFunctionDataSafe = (functionName: "initializePool" | "multicall", args: unknown[]): Hex =>
  encodeFunctionData({ abi: abis.positionManager, functionName, args: args as never });

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
