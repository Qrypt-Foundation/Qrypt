import { toRlp, keccak256, concat, toHex, numberToHex, createPublicClient, http } from 'viem';
import { secp256k1 } from '@noble/curves/secp256k1.js';

export const RPC = process.env.DAISUGI_RPC ?? 'https://daisugi.fyi/rpc';
export const CHAIN_ID = 0x29d103d8n;
export const MODE = { DEFAULT: 0, VERIFY: 1, SENDER: 2 };
export const SCHEME = { ARBITRARY: 0, SECP256K1: 1 };

const int = (v) => (BigInt(v) === 0n ? '0x' : numberToHex(BigInt(v)));

const frameRlp = (f) => [int(f.mode), int(f.flags), f.target ?? '0x', [int(f.exec), int(f.state ?? 0)], int(f.value ?? 0), f.data ?? '0x'];

const sigRlp = (s, elide) => [int(s.scheme), s.signer ?? '0x', s.msg ?? '0x', elide && !s.msg ? int((s.bytes.length - 2) / 2) : s.bytes];

const body = (tx, elide) => [
  int(CHAIN_ID),
  (tx.nonceKeys ?? []).map(int),
  int(tx.nonce),
  tx.sender,
  tx.frames.map(frameRlp),
  tx.signatures.map((s) => sigRlp(s, elide)),
  [int(tx.maxFee), int(tx.priorityFee)],
  [],
];

export const sigHash = (tx) => keccak256(concat(['0x06', toRlp(body(tx, true))]));
export const encode = (tx) => concat(['0x06', toRlp(body(tx, false))]);

export const totalLimits = (frames) => frames.reduce((a, f) => a + BigInt(f.exec) + BigInt(f.state ?? 0), 0n);

export function secpSign(digestHex, privHex) {
  const sig = secp256k1.sign(Buffer.from(digestHex.slice(2), 'hex'), Buffer.from(privHex.replace(/^0x/, ''), 'hex'), { prehash: false, format: 'recovered' });
  const b = Buffer.from(sig);
  // noble 'recovered' format is recovery || r || s, which is the v || r || s layout the node wants
  return '0x' + b.toString('hex');
}

export async function rpc(method, params) {
  const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const j = await r.json();
  if (j.error) throw Object.assign(new Error(`${method}: ${j.error.message}${j.error.data ? ' ' + JSON.stringify(j.error.data) : ''}`), { rpcError: j.error });
  return j.result;
}

export async function waitReceipt(hash, timeoutMs = 120000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const r = await rpc('eth_getTransactionReceipt', [hash]);
    if (r) return r;
    await new Promise((res) => setTimeout(res, 2000));
  }
  throw new Error('receipt timeout ' + hash);
}
