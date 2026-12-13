import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { getContractAddress, keccak256, concat, parseEther } from 'viem';
import { buildEoaTx, EOA } from './eoa.mjs';
import { MODE, encode, rpc, waitReceipt } from './frametx.mjs';

const SPIKE = '/private/tmp/claude-501/-Users-yashj-dev-ethmumbai-2026/710e9555-dce8-4818-ba87-cd8abf856903/scratchpad/spike';
const SOLC = '/Users/yashj/Library/Application Support/svm/0.8.30/solc-0.8.30';
const DEPLOYER = '0x4e59b44847b379578588920cA78FbF26c0B4956C';
const SALT = keccak256(new TextEncoder().encode('qrypt-daisugi-spike-v1'));

const verifierInit = readFileSync(`${SPIKE}/verifier.initcode.hex`, 'utf8').trim();
const verifier = getContractAddress({ opcode: 'CREATE2', from: DEPLOYER, salt: SALT, bytecode: verifierInit });

const pk = readFileSync(`${SPIKE}/pk_ntt.hex`, 'utf8').trim().slice(2);
const yul = readFileSync(`${SPIKE}/account.template.yul`, 'utf8').replace('__VERIFIER__', verifier).replace('__PK__', pk);
writeFileSync(`${SPIKE}/account.yul`, yul);
const out = execFileSync(SOLC, ['--strict-assembly', '--optimize', '--bin', `${SPIKE}/account.yul`]).toString().trim().split('\n');
const accountInit = '0x' + out[out.length - 1].trim();
const account = getContractAddress({ opcode: 'CREATE2', from: DEPLOYER, salt: SALT, bytecode: accountInit });

const codeLen = async (a) => (await rpc('eth_getCode', [a, 'latest'])).length / 2 - 1;
console.log({ EOA, balance: BigInt(await rpc('eth_getBalance', [EOA, 'latest'])), verifier, account, accountInitBytes: accountInit.length / 2 - 1 });

const frames = [];
if ((await codeLen(verifier)) === 0) frames.push({ mode: MODE.SENDER, flags: 0, target: DEPLOYER, exec: 5_000_000, state: 0, data: concat([SALT, verifierInit]) });
if ((await codeLen(account)) === 0) frames.push({ mode: MODE.SENDER, flags: 0, target: DEPLOYER, exec: 400_000, state: 0, data: concat([SALT, accountInit]) });
const fund = parseEther(process.env.FUND ?? '0.2');
if (BigInt(await rpc('eth_getBalance', [account, 'latest'])) < fund / 2n) frames.push({ mode: MODE.SENDER, flags: 0, target: account, exec: 60_000, state: 0, value: fund });

if (frames.length) {
  const tx = await buildEoaTx(frames);
  const hash = await rpc('eth_sendRawTransaction', [encode(tx)]);
  console.log('deploy tx', hash);
  const r = await waitReceipt(hash);
  console.log('status', r.status, 'block', BigInt(r.blockNumber), 'gasUsed', BigInt(r.gasUsed));
  console.log(JSON.stringify(r.frameReceipts ?? r, null, 1).slice(0, 3000));
}
console.log({ verifierCode: await codeLen(verifier), accountCode: await codeLen(account), accountBalance: BigInt(await rpc('eth_getBalance', [account, 'latest'])) });
writeFileSync(`${SPIKE}/deployments.json`, JSON.stringify({ chainId: 701563864, verifier, account, salt: SALT }, null, 2));
