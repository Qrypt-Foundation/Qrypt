import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createPublicClient, encodeDeployData, http, keccak256, toBytes, type Abi, type Address, type Hex, type PublicClient } from "viem";
import { generatePrivateKey, privateKeyToAddress } from "viem/accounts";
import { Mode, create2Address, create2Frame, frame, sendEoaTx, type Frame } from "@qpay/frametx";
import { NODE_RPC, ROOT, STATE_DIR } from "./config.ts";

/** A key in `.qpay/daisugi-<name>.key`, created on first use. Testnet only; never committed. */
export function stateKey(name: string): Hex {
  mkdirSync(STATE_DIR, { recursive: true });
  const path = resolve(STATE_DIR, `daisugi-${name}.key`);
  if (!existsSync(path)) writeFileSync(path, generatePrivateKey(), { mode: 0o600 });
  return readFileSync(path, "utf8").trim() as Hex;
}

export async function connect() {
  const client = createPublicClient({ transport: http(NODE_RPC) }) as PublicClient;
  const chainId = BigInt(await client.getChainId());
  const deployerKey = (process.env.QPAY_DEPLOYER_KEY as Hex | undefined) ?? stateKey("deployer");
  return { chainId, rpc: NODE_RPC, client, deployerKey, deployer: privateKeyToAddress(deployerKey) };
}
export type Ctx = Awaited<ReturnType<typeof connect>>;

export interface Artifact {
  abi: Abi;
  bytecode: Hex;
}

/** Reads a Foundry artifact from `contracts/out` or `contracts/falcon/out`. */
export function artifact(project: "contracts" | "contracts/falcon", name: string, source = `${name}.sol`): Artifact {
  const json = JSON.parse(readFileSync(resolve(ROOT, project, "out", source, `${name}.json`), "utf8"));
  return { abi: json.abi, bytecode: json.bytecode.object };
}

export const SALT = keccak256(toBytes("qrypt/daisugi/v1"));

/** Sends the deployer's own frame transaction and fails loudly if any SENDER frame reverted. */
export async function send(ctx: Ctx, calls: Omit<Frame, "mode">[], what: string) {
  const { hash, receipt } = await sendEoaTx(ctx.rpc, ctx.chainId, ctx.deployerKey, calls);
  const failed = (receipt.frameReceipts ?? []).findIndex((f) => f.status !== "0x1");
  if (receipt.status !== "0x1" || failed >= 0) throw new Error(`${what} failed in frame ${failed} (${hash})`);
  return receipt;
}

/** CREATE2-deploys `art` with `args` unless the address already holds code. Idempotent across reruns. */
export async function deploy(ctx: Ctx, art: Artifact, args: unknown[] = [], salt = SALT): Promise<Address> {
  const initcode = art.abi.some((x) => x.type === "constructor") ? encodeDeployData({ abi: art.abi, bytecode: art.bytecode, args }) : art.bytecode;
  return deployInitcode(ctx, initcode, salt);
}

export async function deployInitcode(ctx: Ctx, initcode: Hex, salt = SALT): Promise<Address> {
  const address = create2Address(salt, initcode);
  if ((await ctx.client.getCode({ address }))?.length) return address;
  await send(ctx, [create2Frame(salt, initcode)], `deploy ${address}`);
  if (!(await ctx.client.getCode({ address }))?.length) throw new Error(`no code at ${address} after deploy`);
  return address;
}

export const callFrame = (to: Address, data: Hex, value = 0n, execution = 300_000n) => {
  const { mode: _m, ...f } = frame(Mode.SENDER, { target: to, data, value, execution });
  return f;
};
