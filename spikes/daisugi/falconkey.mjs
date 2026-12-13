import { readFileSync, writeFileSync } from 'node:fs';
import { createNobleFalconSigner } from './signer.mjs';
const seed = Buffer.from(readFileSync('/Users/yashj/dev/ethmumbai_2026/.qpay/daisugi-falcon-seed.hex', 'utf8').trim(), 'hex');
export const falcon = createNobleFalconSigner(new Uint8Array(seed));
if (process.argv[2] === 'coeffs') writeFileSync('/Users/yashj/dev/ethmumbai_2026/contracts/falcon/test/fixtures/spike_daisugi_coeffs.hex', '0x' + Buffer.from(falcon.publicKeyCoeffs).toString('hex'));
