import { readFileSync } from 'node:fs';
import { privateKeyToAddress } from 'viem/accounts';
import { MODE, SCHEME, encode, sigHash, secpSign, rpc, totalLimits } from './frametx.mjs';

export const EOA_KEY = readFileSync('/Users/yashj/dev/ethmumbai_2026/.qpay/daisugi-deployer.key', 'utf8').trim();
export const EOA = privateKeyToAddress(EOA_KEY);

export async function buildEoaTx(senderFrames, { feePerGas = 5_000_000_000n, priorityFee = 1_000_000_000n } = {}) {
  const nonce = BigInt(await rpc('eth_getTransactionCount', [EOA, 'pending']));
  const frames = [{ mode: MODE.VERIFY, flags: 3, target: null, exec: 20_000, state: 0 }, ...senderFrames];
  const tx = { nonce, sender: EOA, frames, signatures: [{ scheme: SCHEME.SECP256K1, signer: null, msg: null, bytes: '0x' + '00'.repeat(65) }], maxFee: (totalLimits(frames) + 400_000n) * feePerGas, priorityFee };
  tx.signatures[0].bytes = secpSign(sigHash(tx), EOA_KEY);
  return tx;
}
