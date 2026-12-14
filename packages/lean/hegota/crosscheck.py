"""Check the TypeScript fixture with py-lean-pq 0.23.0b3, the binding execution-specs 58942c65b3 verifies with.

    uv run --no-project --python 3.12 --with py-lean-pq==0.23.0b3 python -I packages/lean/hegota/crosscheck.py

It imports nothing from this repository: it reads the fixture JSON and runs the binding's own key generation,
signer and verifier on it.
"""

import json
import sys
from pathlib import Path

import py_lean_pq

HERE = Path(sys.argv[0]).resolve().parent
fixture = json.loads((HERE / "fixtures/qrypt-canonical.json").read_text())
vectors = json.loads((HERE / "fixtures/leansphincs-vectors-58942c65b3.json").read_text())
unhex = lambda h: bytes.fromhex(h[2:])


def accepts(pk, message, signature):
    try:
        py_lean_pq.sphincs_verify(pk, message, signature)
    except py_lean_pq.LeanPqError:
        return False
    return True


pk, message, signature = unhex(fixture["publicKey"]), unhex(fixture["paddedMessage"]), unhex(fixture["signature"])
assert message == unhex(fixture["sigHash"]) + bytes(4), "message is the signing hash and four zero bytes"
assert accepts(pk, message, signature), "binding rejects the TypeScript signature"
print("binding accepts the TypeScript signature of the canonical digest")

flipped = bytearray(signature)
flipped[-1] ^= 1
assert not accepts(pk, message, bytes(flipped))
assert not accepts(pk, unhex(fixture["sigHash"]) + b"\x00\x00\x00\x01", signature)
print("binding rejects a flipped signature bit and a nonzero pad")

key = py_lean_pq.SphincsSecretKey.from_seed(unhex(fixture["seed"]))
assert bytes(key.public_key) == pk, "binding derives a different public key from the seed"
assert bytes(key.sign(message)) == signature, "binding signs different bytes"
print("binding derives the same public key and the same signature from the published seed")

for v in vectors:
    assert accepts(unhex(v["publicKey"]), unhex(v["message"]), unhex(v["signature"])) == v["valid"], v["name"]
print(f"binding agrees with all {len(vectors)} execution-specs vectors")
