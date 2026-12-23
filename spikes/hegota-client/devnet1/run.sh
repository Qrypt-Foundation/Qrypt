#!/bin/sh
# Account v3 and Qrypt's TypeScript-built v3 transactions in the devnet-1 reference client. See ../README.md.
set -eu
cd "$(dirname "$0")/../../.."
spikes/hegota-client/devnet1/setup.sh
pnpm exec tsx spikes/hegota-client/devnet1/account-v3.ts
pnpm exec tsx spikes/hegota-client/devnet1/tx-v3.ts
