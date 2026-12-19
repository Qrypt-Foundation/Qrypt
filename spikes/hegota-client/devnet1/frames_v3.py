"""
A line-oriented reference chain for frame transactions that Qrypt's
TypeScript builds and signs (buildV3 in packages/protocol). Same client
and patch as account_v3.py, whose `Chain` it reuses: one block over an
explicit prestate, transactions in the order they arrive.

Each stdin line is one JSON request, and each answer is one JSON line:

    {"op": "init", "alloc": {...}}                 -> {"ok": true}
    {"op": "send", "raw": "0x06..." | "0x02..."}   -> inclusion, receipt, reference hashes and gas
    {"op": "call", "to": "0x..", "data": "0x.."}   -> eth_call-style result
    {"op": "account", "address": "0x..", "slots": ["0x.."]}

Run by tx-v3.ts. Public test keys only.
"""

import json
import sys
from pathlib import Path
from typing import Any, Dict

sys.path.insert(0, str(Path(__file__).resolve().parent))
from account_v3 import Chain, unhex  # noqa: E402
from ethereum.forks.bogota.transactions import decode_transaction, encode_transaction  # noqa: E402
from ethereum.state import Address  # noqa: E402
from ethereum_rlp import rlp  # noqa: E402
from ethereum_types.bytes import Bytes  # noqa: E402


def handle(chain: Dict[str, Chain], request: Dict[str, Any]) -> Dict[str, Any]:
    op = request["op"]
    if op == "init":
        chain["c"] = Chain(request["alloc"])
        return {"ok": True}
    c = chain["c"]
    if op == "send":
        raw = unhex(request["raw"])
        decoded = decode_transaction(Bytes(raw))
        encoded = encode_transaction(decoded)
        encoded = encoded if isinstance(encoded, bytes) else rlp.encode(encoded)
        return {"rawIsCanonical": bytes(encoded) == raw, **c.send(decoded)}
    if op == "call":
        return c.call(Address(unhex(request["to"])), unhex(request["data"]))
    if op == "account":
        return c.account(Address(unhex(request["address"])), [unhex(s) for s in request.get("slots", [])])
    raise ValueError(f"unknown op {op}")


def main() -> int:
    chain: Dict[str, Chain] = {}
    for line in sys.stdin:
        if not line.strip():
            continue
        try:
            answer = handle(chain, json.loads(line))
        except Exception as error:  # the driver reports it with the request that caused it
            answer = {"fault": f"{type(error).__name__}: {error}"}
        sys.stdout.write(json.dumps(answer) + "\n")
        sys.stdout.flush()
    return 0


if __name__ == "__main__":
    sys.exit(main())
