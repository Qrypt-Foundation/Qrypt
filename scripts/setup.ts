// Deploys Qrypt's contracts on Daisugi and writes deployments/<chainId>.json. Idempotent: every contract is
// CREATE2-deployed, so a rerun skips what exists and only tops up the sponsor and onboarding keys.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { encodeFunctionData, erc20Abi, keccak256, parseAbi, parseEther, type Address, type Hex } from "viem";
import { privateKeyToAddress } from "viem/accounts";
import { falconFromSeed } from "@qpay/falcon";
import { accountAddress, accountInitcode, accountSalt, bytesToHex, create2Frame } from "@qpay/frametx";
import { NODE_RPC, ROOT, deploymentPath, loadDeployment, type Deployment } from "./lib/config.ts";
import { artifact, callFrame, connect, deploy, send, stateKey, type Ctx } from "./lib/chain.ts";
import { loadSeed } from "./lib/seed.ts";

const USDC_PER_ETH = 3000n * 10n ** 6n;
const TEST_EURO = { name: "Test Euro", symbol: "tEUR", decimals: 6 };
const FLOATS = { sponsor: parseEther("4"), onboard: parseEther("1") };
const DEMO_USDC = 1000n * 10n ** 6n;
const ACCOUNT_DEPLOY_GAS = 2_000_000n;
const mintAbi = parseAbi(["function mint(address to, uint256 amount)"]);

async function topUp(ctx: Ctx, to: Address, target: bigint) {
  const balance = await ctx.client.getBalance({ address: to });
  if (balance >= target / 2n) return;
  await send(ctx, [callFrame(to, "0x", target - balance, 50_000n)], `fund ${to}`);
}

export async function nttKeyOf(ctx: Ctx, keyConverter: Address, coeffs: Uint8Array): Promise<Hex> {
  const converter = artifact("contracts/falcon", "FalconKeyConverter");
  return (await ctx.client.readContract({ address: keyConverter, abi: converter.abi, functionName: "toNttKey", args: [bytesToHex(coeffs)] })) as Hex;
}

async function main() {
  const ctx = await connect();
  const chainId = Number(ctx.chainId);
  const log = (k: string, v: string) => console.log(`${k.padEnd(16)} ${v}`);
  log("chain", String(chainId));
  log("deployer", `${ctx.deployer} (${(await ctx.client.getBalance({ address: ctx.deployer })) / 10n ** 15n} mETH)`);

  const verifier = await deploy(ctx, artifact("contracts/falcon", "QryptFalconVerifier"));
  const keyConverter = await deploy(ctx, artifact("contracts/falcon", "FalconKeyConverter"));
  const usdc = await deploy(ctx, artifact("contracts", "MockUSDC"));
  const tEur = await deploy(ctx, artifact("contracts", "MockToken"), [TEST_EURO.name, TEST_EURO.symbol, TEST_EURO.decimals]);
  log("verifier", verifier);
  log("keyConverter", keyConverter);
  log("usdc", usdc);
  log("tEUR", tEur);

  const account = artifact("contracts", "QryptAccount", "QryptAccount.yul");
  const runtime = JSON.parse(readFileSync(resolve(ROOT, "contracts/out/QryptAccount.yul/QryptAccount.json"), "utf8")).deployedBytecode.object as Hex;

  const sponsor = privateKeyToAddress(stateKey("sponsor"));
  const onboard = privateKeyToAddress(stateKey("onboard"));
  await topUp(ctx, sponsor, FLOATS.sponsor);
  await topUp(ctx, onboard, FLOATS.onboard);
  log("sponsor", sponsor);
  log("onboard", onboard);

  const nttKey = await nttKeyOf(ctx, keyConverter, falconFromSeed(loadSeed()).publicKeyCoeffs);
  const demo = accountAddress(account.bytecode, verifier, nttKey);
  if (!(await ctx.client.getCode({ address: demo }))?.length) {
    await send(
      ctx,
      [create2Frame(accountSalt(nttKey), accountInitcode(account.bytecode, verifier, nttKey), ACCOUNT_DEPLOY_GAS), callFrame(usdc, encodeFunctionData({ abi: mintAbi, functionName: "mint", args: [demo, DEMO_USDC] }))],
      "deploy demo account",
    );
  }
  const deployedRuntime = await ctx.client.getCode({ address: demo });
  if (keccak256(deployedRuntime!) !== keccak256(runtime)) throw new Error("deployed account runtime differs from the artifact");
  log("account", `${demo} (${await ctx.client.readContract({ address: usdc, abi: erc20Abi, functionName: "balanceOf", args: [demo] })} USDC units)`);

  let previous: Partial<Deployment> = {};
  try {
    previous = loadDeployment(chainId);
  } catch {}
  const deployment: Deployment = {
    chainId,
    rpc: NODE_RPC,
    explorer: "https://explorer.daisugi.fyi",
    startBlock: previous.startBlock ?? Number(await ctx.client.getBlockNumber()) - 1_000,
    verifier,
    keyConverter,
    usdc,
    sponsor,
    accountCode: account.bytecode,
    accountCodeHash: keccak256(runtime),
    account: demo,
    usdcPerEth: USDC_PER_ETH.toString(),
    tokens: [{ address: tEur, ...TEST_EURO }],
    ...(previous.uniswap ? { uniswap: previous.uniswap } : {}),
  };
  mkdirSync(resolve(ROOT, "deployments"), { recursive: true });
  writeFileSync(deploymentPath(chainId), JSON.stringify(deployment, null, 2) + "\n");
  log("written", deploymentPath(chainId));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
