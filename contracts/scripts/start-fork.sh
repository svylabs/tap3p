#!/usr/bin/env bash
set -euo pipefail

# Load .env if present
if [ -f .env ]; then
  set -a
  source .env
  set +a
fi

RPC_URL="${MAINNET_RPC_URL:-${ALCHEMY_MAINNET_RPC_URL:-}}"
if [ -z "$RPC_URL" ] || [[ "$RPC_URL" == *"YOUR_ALCHEMY_API_KEY"* ]]; then
  echo "Error: Set MAINNET_RPC_URL or ALCHEMY_MAINNET_RPC_URL in .env (copy from .env.example)"
  exit 1
fi

ARGS=(
  --fork-url "$RPC_URL"
  --host 127.0.0.1
  --port 8545
  --chain-id 31337
)

if [ -n "${FORK_BLOCK_NUMBER:-}" ]; then
  ARGS+=(--fork-block-number "$FORK_BLOCK_NUMBER")
  echo "Starting Anvil Mainnet Fork at block $FORK_BLOCK_NUMBER on http://127.0.0.1:8545 ..."
else
  echo "Starting Anvil Mainnet Fork (latest block) on http://127.0.0.1:8545 ..."
fi

exec anvil "${ARGS[@]}"
