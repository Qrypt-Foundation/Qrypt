#!/usr/bin/env bash
# Only the pinned source and build dependencies require downloads. No blockchain RPC or live sender.
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
cd "$root"
suite="$root/spikes/first-payment"
cases="$suite/nethermind"
work=$(mktemp -d "${TMPDIR:-/tmp}/qrypt-first-payment.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
revision=af50ed19171295395ea12513f6d9464b782f4c5a
archive=25b4a4976dbbcb6d65dba3595090c746c3c804a56089f3f2fcd1dec03eda5669
export DOTNET_NOLOGO=1 DOTNET_CLI_TELEMETRY_OPTOUT=1
experiments=""
variants=(legacy historical inline proxy lean)
extra_sources=("$suite/security/policy.test.ts")
if [[ ${1:-} == --experiments ]]; then
  shift
  experiments=1
  variants+=(custom migration)
  extra_sources+=("$suite/custom/generate.ts" "$suite/migration/generate.ts")
fi

check_hash() {
  node -e '
    const digest = require("node:crypto").createHash("sha256").update(require("node:fs").readFileSync(process.argv[1])).digest("hex")
    if (digest !== process.argv[2]) throw Error("Unexpected SHA-256 for " + process.argv[1] + ": " + digest)
  ' "$1" "$2"
}
for tool in forge node tar; do
  command -v "$tool" >/dev/null || { echo "Missing $tool. See spikes/first-payment/README.md" >&2; exit 1; }
done
test -x node_modules/.bin/tsx || { echo "Run pnpm install --frozen-lockfile first" >&2; exit 1; }
if [[ ${1:-} == --temporary-sdk && $(uname -sm) == "Darwin arm64" ]]; then
  # The SDK and packages stay in the disposable test directory.
  export DOTNET_ROOT="$work/dotnet" DOTNET_CLI_HOME="$work/home" NUGET_PACKAGES="$work/nuget"
  mkdir "$DOTNET_ROOT"
  sdk="https://builds.dotnet.microsoft.com/dotnet/Sdk/10.0.405/dotnet-sdk-10.0.405-osx-arm64.tar.gz"
  if [[ -n "${QRYPT_SDK_TARBALL:-}" ]]; then
    cp "$QRYPT_SDK_TARBALL" "$work/sdk.tar.gz"
  else
    curl -fsSL --retry 2 "$sdk" -o "$work/sdk.tar.gz"
  fi
  echo "4930fde3d05c805ea811953d18fdad639dc5b06d865a24a5cbfa19552ec136b5cd30795d73c9cac5df4ec7e3f8c9236df154d2edb3ee3adbee0156f674cf4543  $work/sdk.tar.gz" | shasum -a 512 -c -
  tar -xzf "$work/sdk.tar.gz" -C "$DOTNET_ROOT"
  export PATH="$DOTNET_ROOT:$PATH"
elif [[ $# -ne 0 ]]; then
  echo "Only Apple Silicon supports --temporary-sdk. Otherwise run without arguments with .NET 10 installed." >&2
  exit 1
fi
command -v dotnet >/dev/null || { echo "Install the .NET 10 SDK or use --temporary-sdk on Apple Silicon" >&2; exit 1; }
check_hash "$cases/historical.json" fca6bf3e32ca47ee1d858a8c1999dcf63a7c58eb27d534d54fbb8810644b35a3
cp "$cases/historical.json" "$work/historical.json"
node_modules/.bin/tsc --noEmit --ignoreConfig --target es2022 --module esnext --moduleResolution bundler \
  --types node --strict --skipLibCheck --allowImportingTsExtensions --noUnusedLocals "$cases"/*.ts "$suite"/lean/test/*.ts "$suite/benchmark.ts" "${extra_sources[@]}"
node --test "$suite"/lean/test/*.test.ts "$suite/security/policy.test.ts"

forge build --root contracts/falcon --out "$work/foundry" --cache-path "$work/forge-cache" --skip test --skip script
export QRYPT_VERIFIER_ARTIFACT="$work/foundry/QryptFalconVerifier.sol/QryptFalconVerifier.json"
if [[ -z "${SOLC:-}" ]]; then
  for compiler in "$HOME/.svm/0.8.30/solc-0.8.30" "$HOME/Library/Application Support/svm/0.8.30/solc-0.8.30"; do
    if [[ -x "$compiler" ]]; then export SOLC="$compiler"; break; fi
  done
fi
node_modules/.bin/tsx "$cases/legacy.ts" > "$work/legacy.json"
for variant in inline proxy; do
  node_modules/.bin/tsx "$cases/compact.ts" "$variant" > "$work/$variant.json"
done
node_modules/.bin/tsx "$cases/lean.ts" "$work/historical.json" > "$work/lean.json"

if [[ -n "${experiments:-}" ]]; then
  for variant in custom migration; do
    node_modules/.bin/tsx "$suite/$variant/generate.ts" "$work/historical.json" > "$work/$variant.json"
  done
fi

if [[ -n "${NETHERMIND_TARBALL:-}" ]]; then
  cp "$NETHERMIND_TARBALL" "$work/client.tar.gz"
else
  curl -fsSL --retry 2 "https://codeload.github.com/NethermindEth/nethermind/tar.gz/$revision" -o "$work/client.tar.gz"
fi
check_hash "$work/client.tar.gz" "$archive"
mkdir "$work/nm"
tar -xzf "$work/client.tar.gz" --strip-components=1 -C "$work/nm"
cd "$work/nm"
# Fix the transitive NuGet advisory GHSA-jhxf-6qff-p2jg in this scratch build only.
sed 's|</Project>|  <ItemGroup><PackageVersion Include="Microsoft.Bcl.Cryptography" Version="10.0.16" /></ItemGroup></Project>|' \
  Directory.Packages.props > "$work/pinned.props"
mv "$work/pinned.props" Directory.Packages.props
project=src/Nethermind/Nethermind.Evm.Test
cp "$cases/QryptFirstPayment.cs" "$project/"
dotnet build "$project/Nethermind.Evm.Test.csproj" -c Release -p:RunAnalyzers=false -m:4 --verbosity quiet
assembly=src/Nethermind/artifacts/bin/Nethermind.Evm.Test/release/Nethermind.Evm.Test.dll
for variant in "${variants[@]}"; do
  echo "=== $variant ==="
  if ! QRYPT_CASE="$work/$variant.json" dotnet "$assembly" --filter 'FullyQualifiedName~QryptFirstPayment' \
      --output Detailed --show-stdout All --no-ansi > "$work/$variant.log" 2>&1; then
    cat "$work/$variant.log" >&2
    exit 1
  fi
  grep -E '^QRYPT |^  succeeded:' "$work/$variant.log"
done

# Compile sequentially because the two test projects share build artifacts.
pool=src/Nethermind/Nethermind.TxPool.Test
cp "$cases/QryptBudget.cs" "$pool/"
dotnet build "$pool/Nethermind.TxPool.Test.csproj" -c Release -p:RunAnalyzers=false -m:4 --verbosity quiet
assembly=src/Nethermind/artifacts/bin/Nethermind.TxPool.Test/release/Nethermind.TxPool.Test.dll
export QRYPT_BUDGET_CASES
QRYPT_BUDGET_CASES=$(node -e 'console.log(JSON.stringify(process.argv.slice(2).map(v => process.argv[1]+"/"+v+".json")))' "$work" "${variants[@]}")
if ! dotnet "$assembly" --filter 'FullyQualifiedName~QryptBudget' --output Detailed --show-stdout All --no-ansi > "$work/budget.log" 2>&1; then
  cat "$work/budget.log" >&2
  exit 1
fi
grep -E '^QRYPT |^  succeeded:' "$work/budget.log"
