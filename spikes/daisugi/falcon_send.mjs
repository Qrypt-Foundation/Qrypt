import { readFileSync } from 'node:fs';
import { parseEther } from 'viem';
import { falcon } from './falconkey.mjs';
import { MODE, SCHEME, encode, sigHash, rpc, waitReceipt, totalLimits } from './frametx.mjs';

const { account } = JSON.parse(readFileSync('/private/tmp/claude-501/-Users-yashj-dev-ethmumbai-2026/710e9555-dce8-4818-ba87-cd8abf856903/scratchpad/spike/deployments.json', 'utf8'));
const VERIFY_GAS = Number(process.env.VERIFY_GAS ?? 450_000);
const SINK = '0x000000000000000000000000000000000000dEaD';

const nonce = BigInt(await rpc('eth_getTransactionCount', [account, 'pending']));
const frames = [
  { mode: MODE.VERIFY, flags: 3, target: null, exec: VERIFY_GAS, state: 0 },
  { mode: MODE.SENDER, flags: 0, target: SINK, exec: 40_000, state: 0, value: parseEther('0.001') },
];
const tx = { nonce, sender: account, frames, signatures: [{ scheme: SCHEME.ARBITRARY, signer: null, msg: null, bytes: '0x' + '00'.repeat(1064) }], maxFee: (totalLimits(frames) + 100_000n) * 5_000_000_000n, priorityFee: 1_000_000_000n };
const digest = sigHash(tx);
tx.signatures[0].bytes = '0x' + Buffer.from(falcon.sign(Buffer.from(digest.slice(2), 'hex'))).toString('hex');
if (sigHash(tx) !== digest) throw new Error('sig hash must not depend on the elided signature bytes');
if (process.env.TAMPER) tx.signatures[0].bytes = tx.signatures[0].bytes.slice(0, 1000) + (tx.signatures[0].bytes[1000] === '0' ? '1' : '0') + tx.signatures[0].bytes.slice(1001);

const raw = encode(tx);
const sinkBefore = BigInt(await rpc('eth_getBalance', [SINK, 'latest']));
console.log({ account, nonce, digest, rawBytes: raw.length / 2 - 1, verifyLimit: VERIFY_GAS, tamper: !!process.env.TAMPER });
const hash = await rpc('eth_sendRawTransaction', [raw]);
console.log('admitted', hash);
const r = await waitReceipt(hash);
console.log('included block', BigInt(r.blockNumber), 'status', r.status, 'tx gasUsed', BigInt(r.gasUsed), 'effectiveGasPrice', r.effectiveGasPrice && BigInt(r.effectiveGasPrice));
for (const [i, f] of (r.frameReceipts ?? []).entries()) console.log(`frame ${i}`, f.status, 'gas', BigInt(f.gasUsed));
console.log('sink delta wei', BigInt(await rpc('eth_getBalance', [SINK, 'latest'])) - sinkBefore);
