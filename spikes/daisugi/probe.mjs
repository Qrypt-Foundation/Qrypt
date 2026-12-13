import { buildEoaTx, EOA } from './eoa.mjs';
import { MODE, encode, rpc } from './frametx.mjs';
console.log('EOA', EOA, 'balance', BigInt(await rpc('eth_getBalance', [EOA, 'latest'])));
const tx = await buildEoaTx([{ mode: MODE.SENDER, flags: 0, target: '0x000000000000000000000000000000000000dEaD', exec: 30_000, state: 0 }]);
try { console.log('sent', await rpc('eth_sendRawTransaction', [encode(tx)])); } catch (e) { console.log('rejected:', e.message); }
