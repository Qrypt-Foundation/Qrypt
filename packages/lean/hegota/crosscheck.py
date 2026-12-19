"""Check the TypeScript fixture with py-lean-pq 0.25.0, the leanVM bindings-v0.25.0 build devnet-1 clients run.

    uv run --no-project --python 3.12 --with py-lean-pq==0.25.0 python -I packages/lean/hegota/crosscheck.py

It imports nothing from this repository: it reads the fixture JSON files and runs the binding's own key generation,
signer and verifier on them.
"""

import json
import sys
from pathlib import Path

import py_lean_pq

HERE = Path(sys.argv[0]).resolve().parent
fixture = json.loads((HERE / "fixtures/qrypt-public-key.json").read_text())
vectors = json.loads((HERE / "fixtures/leansphincs-vectors-27c690a43.json").read_text())
unhex = lambda h: bytes.fromhex(h[2:])


def accepts(pk, message, signature):
    try:
        py_lean_pq.sphincs_verify(pk, message, signature)
    except py_lean_pq.LeanPqError:
        return False
    return True


pk, message, signature = unhex(fixture["publicKey"]), unhex(fixture["message"]), unhex(fixture["signature"])
assert len(message) == 40, "the message is the 40-byte signing hash, unpadded"
assert accepts(pk, message, signature), "binding rejects the TypeScript signature"
print("binding accepts the TypeScript signature of the 40-byte signing hash")

flipped = bytearray(signature)
flipped[-1] ^= 1
assert not accepts(pk, message, bytes(flipped))
assert not accepts(pk, message[:32] + bytes(8), signature)
print("binding rejects a flipped signature bit and a zero-padded 32-byte message")

key = py_lean_pq.SphincsSecretKey.from_seed(unhex(fixture["seed"]))
assert bytes(key.public_key) == pk, "binding derives a different public key from the seed"
assert bytes(key.sign(message)) == signature, "binding signs different bytes"
print("binding derives the same public key and the same signature from the published seed")

derivation = py_lean_pq.SphincsSecretKey.from_seed(unhex("0xad9076460962590fbd4e39a37898910797be2eec6f54bbb63e0e3ade003e9b31"))
assert bytes(derivation.public_key).hex() == "356e036346283a7a775fce6000660fae57caa28a0eb83c7389e31ed651ff0bd4dd4e9227bbd63004"
print("binding derives the lean-sphincs #117 test vector's public key")

for v in vectors:
    assert accepts(unhex(v["publicKey"]), unhex(v["message"]), unhex(v["signature"])) == v["valid"], v["name"]
print(f"binding agrees with all {len(vectors)} lean-sphincs 27c690a43 vectors")
