#!/bin/sh
# Reproduce everything: pinned reference client, Qrypt-encoded fixtures, verdicts.
set -eu
cd "$(dirname "$0")/../.."
spikes/hegota-client/setup.sh
pnpm exec tsx spikes/hegota-client/build.ts
pnpm exec tsx spikes/hegota-client/verify.ts
pnpm exec tsx spikes/hegota-client/account.ts
pnpm exec tsx spikes/hegota-client/account-v2.ts
