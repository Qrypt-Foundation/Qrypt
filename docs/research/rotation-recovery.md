# Recovery after rotation · 13 December 2026

## Public Daisugi run

Following [rotation at block 180340](rotation.md), the built wallet rejected the pre-rotation encrypted backup in a fresh Chromium context. A second fresh context restored the replacement file, showed the original address and passed the deployed account's ERC-1271 self-check. Only local app assets and Daisugi RPC were allowed.

The restored wallet [sent 0.0001 test ETH at block 180342](https://explorer.daisugi.fyi/tx/0xb89a86952968300f53ca43c5074e538060454221a5dc2ac7a350f978e29edd26) to the same disposable recipient used in the [payment tests](phase-2-live.md). Both frames succeeded, nonce advanced from 6 to 7, and the account paid 322,732,259,110 wei. No deployment frame was needed.

Run `pnpm test:lean:receipts` for the [public receipt and balance checks](../../scripts/verify-lean-receipts.ts). Public chain state establishes payment under the replacement key. The restore flow and refusal of the old file were browser observations.

## Passkey recovery regression

Run `pnpm test:lean` for the [isolated Chromium scenario](../../scripts/e2e-lean.ts). It saves a recovery record before rotation, rotates and saves a new record using the same passkey. It then navigates from https://localhost to https://localhost:8443. These intercepted origins have independent storage and share a WebAuthn relying party. The first vault stays intact. At the second origin the test checks that no wallet vault exists, then the simulated recovery service returns the older encrypted record. The [driver](https://github.com/Qrypt-Foundation/Qrypt/blob/28c689a93ff2d602e0d2e16fe11f279a710749d3/app/src/lib/lean/driver.ts) rejects it because its key no longer matches the account. After reload, the latest record restores the original address. The restored wallet signs a fresh application challenge, which the simulated RPC checks against the replacement key.

Save passkey recovery again after every rotation. Keep the replacement encrypted file and its password separately. The test uses a virtual WebAuthn authenticator and simulated RPC and recovery service. It does not establish hardware passkey sync, cross-device availability or recovery after losing every current backup. No live recovery record was uploaded.
