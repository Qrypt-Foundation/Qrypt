# Shared by up.sh and down.sh: finds Docker and a Kurtosis CLI new enough for the ethereum-package.
# Sourced, not run.
ENCLAVE="${ENCLAVE:-hegota-local}"
KURTOSIS_VERSION=1.23.0
TUNNEL_PORT=2375

say() { printf '%s\n' "$*" >&2; }

# The ethereum-package (Dec 2026) needs Kurtosis 1.23.0 or newer: older engines reject its PortSpec arguments.
find_kurtosis() {
  for k in "${KURTOSIS:-}" "$HOME/.local/share/kurtosis-$KURTOSIS_VERSION/kurtosis" "$(command -v kurtosis || true)"; do
    [ -n "$k" ] && [ -x "$k" ] || continue
    v=$("$k" version 2>/dev/null | sed -n 's/^CLI Version: *//p')
    case "$v" in 1.23.*|1.2[4-9].*|1.[3-9][0-9].*|[2-9].*) KURTOSIS="$k"; return 0 ;; esac
  done
  [ "$(uname -s)-$(uname -m)" = Darwin-arm64 ] || { say "Kurtosis >= $KURTOSIS_VERSION not found. Install it and set KURTOSIS=/path/to/kurtosis."; return 1; }
  dir="$HOME/.local/share/kurtosis-$KURTOSIS_VERSION"
  say "Downloading Kurtosis $KURTOSIS_VERSION to $dir"
  mkdir -p "$dir"
  curl -fsSL -o "$dir/k.tgz" "https://github.com/kurtosis-tech/kurtosis-cli-release-artifacts/releases/download/$KURTOSIS_VERSION/kurtosis-cli_${KURTOSIS_VERSION}_darwin_arm64.tar.gz"
  echo "fcb2f372e391049beef7b3593a3efb1d25c918eb7464a077c723c12b97f2d49b  $dir/k.tgz" | shasum -a 256 -c - >&2
  tar -xzf "$dir/k.tgz" -C "$dir" kurtosis
  KURTOSIS="$dir/kurtosis"
}

# Docker Desktop and a plain Linux daemon work as they are. Colima keeps its socket outside /var/run, and Kurtosis bind-mounts
# the socket path from DOCKER_HOST into its own containers, where that path does not exist. A TCP forward of the VM's
# /var/run/docker.sock makes Kurtosis fall back to /var/run/docker.sock, which does exist inside the VM.
ensure_docker() {
  if docker info >/dev/null 2>&1 && [ "$(docker context show 2>/dev/null)" != colima ]; then return 0; fi
  if command -v colima >/dev/null 2>&1; then
    colima status >/dev/null 2>&1 || { say "Starting colima (4 CPUs, 6 GB, 40 GB disk)"; colima start --cpu 4 --memory 6 --disk 40 >&2; }
    if ! DOCKER_HOST="tcp://127.0.0.1:$TUNNEL_PORT" docker info >/dev/null 2>&1; then
      ssh -F "$HOME/.colima/ssh_config" -fN -o ExitOnForwardFailure=yes -L "127.0.0.1:$TUNNEL_PORT:/var/run/docker.sock" colima
    fi
    export DOCKER_HOST="tcp://127.0.0.1:$TUNNEL_PORT"
    docker info >/dev/null 2>&1 && return 0
  fi
  if [ "$(uname -s)" = Darwin ] && [ -d /Applications/Docker.app ]; then
    say "Starting Docker Desktop"
    open -a Docker
    for _ in $(seq 60); do docker info >/dev/null 2>&1 && return 0; sleep 3; done
  fi
  say "No Docker daemon. Start Docker Desktop or colima and rerun."
  return 1
}
