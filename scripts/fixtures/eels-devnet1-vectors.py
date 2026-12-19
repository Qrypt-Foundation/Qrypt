"""Hegota devnet-1 frame transaction vectors in Qrypt's shapes, computed by the execution-specs reference code.

execution-specs PR #4209 (feat/frames-40-byte-sig-hash at 23830a1999da3dcdb1b4b64254d53e42c0aa3df4) implements claims,
the SHAKE256 signature hash and the intrinsic cost of EIP-8141 master. It predates three changes, applied here:
FRAME_TX_INTRINSIC_COST 9,000 (master d2bd6d42), the 48 gas per byte proof floor of EIPs #12973 and the transaction
hash of EIPs #12974. Claims use the 160-bit leanSPHINCS sizes of EIPs #12932; leanSPHINCS proofs are not verified.

Which fields come from where: rawTransaction, signingPreimage, wideSigHash, sigHash, fullHash, resolvedClaims,
secp256k1VerifierAccepts, intrinsicExecution, calldataFloorAt64 and maxGasAt64 are computed by the EELS code.
calldataFloor and maxGas apply this script's reading of #12973 (48 gas per proof byte), and txHash its reading of #12974
(the 32-byte signature hash): derived here, pending upstream vectors (tests-hegota-devnet@v1.0.0). Re-pin when they ship.

  git clone https://github.com/ethereum/execution-specs ~/.cache/qrypt-hegota-devnet1-laneB/execution-specs
  git -C ~/.cache/qrypt-hegota-devnet1-laneB/execution-specs checkout 23830a1999da3dcdb1b4b64254d53e42c0aa3df4
  (cd ~/.cache/qrypt-hegota-devnet1-laneB/execution-specs && uv sync --frozen --python 3.12)
  ~/.cache/qrypt-hegota-devnet1-laneB/execution-specs/.venv/bin/python -I scripts/fixtures/eels-devnet1-vectors.py \
    > scripts/fixtures/hegota-devnet1-eels.json
"""

import hashlib
import json

from ethereum_rlp import rlp
from ethereum_types.bytes import Bytes, Bytes0
from ethereum_types.numeric import U64, U256, Uint
from py_ecc.secp256k1 import secp256k1

from ethereum.crypto.hash import keccak256
from ethereum.forks.bogota.transactions import encode_transaction
from ethereum.forks.bogota.transactions import frame_transaction as ft
from ethereum.forks.bogota.vm.gas import GasCosts
from ethereum.forks.bogota.vm.protocol_verifiers.secp256k1 import secp256k1_verifier
from ethereum.state import Address

COMMIT = "23830a1999da3dcdb1b4b64254d53e42c0aa3df4"
GasCosts.TX_FRAME_INTRINSIC = Uint(9000)
SIGNATURE_FLOOR_GAS_PER_BYTE = Uint(48)
SECP = Address(bytes.fromhex("00000000000000000000000000000000000081a1"))
LEAN = Address(bytes.fromhex("00000000000000000000000000000000000081a3"))
N = secp256k1.N


def stream(label: str, length: int) -> bytes:
    return hashlib.shake_256(b"qrypt-vector:" + label.encode()).digest(length)


def address(label: str) -> Address:
    return Address(stream(label, 20))


SENDER = address("account")
RECIPIENT = address("recipient")
USDC = address("usdc")
SPONSOR_KEY = 0x2
SPONSOR = Address(keccak256(b"".join(c.to_bytes(32, "big") for c in secp256k1.privtopub(SPONSOR_KEY.to_bytes(32, "big"))))[12:])


def frame(mode, flags=0, to=None, execution=0, state=0, value=0, data=b""):
    return ft.Frame(
        mode=ft.FrameMode(mode),
        flags=ft.FrameFlag(flags),
        to=Bytes0(b"") if to is None else to,
        gas_limits=ft.GasLimits(execution=U64(execution), state=U64(state)),
        value=U256(value),
        data=Bytes(data),
    )


def lean_proof(label: str, msg: bytes = bytes(40)):
    return frame(3, to=LEAN, execution=23600, data=ft.encode_claim(stream("pk-" + label, 40), msg) + stream("sig-" + label, 6772))


def secp_claim(signer: Address) -> bytes:
    return ft.encode_claim(bytes(12) + signer, bytes(32))


def transfer(to: Address, amount: int) -> bytes:
    return bytes.fromhex("a9059cbb") + bytes(12) + to + amount.to_bytes(32, "big")


def tx(frames):
    return ft.FrameTransaction(
        chain_id=U64(123456),
        nonce_keys=(),
        nonce=U256(2),
        sender=SENDER,
        frames=tuple(frames),
        fees=ft.TransactionFees(max_fee=Uint(4 * 10**15), max_priority_fee_per_gas=Uint(10**9)),
        blob_versioned_hashes=(),
    )


def signed_by_sponsor(t):
    digest = ft.compute_frame_signature_hash(t)
    v, r, s = secp256k1.ecdsa_raw_sign(digest, SPONSOR_KEY.to_bytes(32, "big"))
    parity = v - 27
    if s > N // 2:
        s, parity = N - s, parity ^ 1
    proof = bytes([parity]) + r.to_bytes(32, "big") + s.to_bytes(32, "big")
    frames = [frame(3, to=SECP, execution=3100, data=secp_claim(SPONSOR) + proof) if f.mode == 3 and f.to == SECP else f for f in t.frames]
    out = tx(frames)
    assert ft.compute_frame_signature_hash_40(out) == ft.compute_frame_signature_hash_40(t)
    return out


def signature_bytes(t) -> Uint:
    return Uint(sum(len(f.data) - ft.claim_length(f.data) for f in t.frames if f.mode == 3 and f.to in (SECP, LEAN)))


def vector(name, t):
    validation = ft.validate_frame_transaction(t)
    intrinsic = validation.intrinsic
    sig = signature_bytes(t)
    floor = Uint(intrinsic.calldata_floor) - (GasCosts.TX_FRAME_FLOOR_PER_BYTE - SIGNATURE_FLOOR_GAS_PER_BYTE) * sig
    total = sum((Uint(f.gas_limits.execution) + Uint(f.gas_limits.state) for f in t.frames), Uint(0))
    state = sum((Uint(f.gas_limits.state) for f in t.frames), Uint(0))
    wide = ft.compute_frame_signature_hash_40(t)
    raw = encode_transaction(t)
    elided = [
        (f.mode, f.flags, f.to, f.gas_limits, f.value, (f.data[: ft.claim_length(f.data)], Uint(len(f.data) - ft.claim_length(f.data))) if f.mode == 3 else f.data)
        for f in t.frames
    ]
    preimage = b"\x06" + rlp.encode((t.chain_id, t.nonce_keys, t.nonce, t.sender, tuple(elided), t.fees, t.blob_versioned_hashes))
    resolved = [ft.resolve_claim(f.data, wide) for f in t.frames if f.mode == 3]
    secp_valid = [
        secp256k1_verifier(ft.resolve_claim(f.data, wide) + f.data[ft.claim_length(f.data) :])
        for f in t.frames
        if f.mode == 3 and f.to == SECP
    ]
    return {
        "name": name,
        "rawTransaction": "0x" + raw.hex(),
        "signingPreimage": "0x" + preimage.hex(),
        "wideSigHash": "0x" + wide.hex(),
        "sigHash": "0x" + wide[:32].hex(),
        "txHash": "0x" + wide[:32].hex(),
        "fullHash": "0x" + keccak256(raw).hex(),
        "resolvedClaims": ["0x" + c.hex() for c in resolved],
        "secp256k1VerifierAccepts": secp_valid,
        "intrinsicExecution": str(intrinsic.execution),
        "calldataFloorAt64": str(intrinsic.calldata_floor),
        "maxGasAt64": str(validation.max_gas),
        "signatureBytes": str(sig),
        "calldataFloor": str(floor),
        "maxGas": str(max(Uint(intrinsic.execution) + total, floor + state)),
    }


verify_self = frame(1, flags=3, execution=6000)
pay = frame(2, to=RECIPIENT, execution=30000, state=183600, value=10**15)
sponsored = tx(
    [
        lean_proof("a"),
        frame(3, to=SECP, execution=3100, data=secp_claim(SPONSOR) + bytes(65)),
        frame(1, flags=2, execution=6000),
        frame(1, flags=1, to=SPONSOR, execution=5000),
        frame(2, to=USDC, execution=45000, state=97920, data=transfer(SPONSOR, 12345)),
        pay,
    ]
)
vectors = [
    vector("self-pay", tx([lean_proof("a"), verify_self, pay])),
    vector("sponsored-usdc", signed_by_sponsor(sponsored)),
    vector("rotation", tx([lean_proof("a"), lean_proof("b"), verify_self, frame(2, execution=30000, data=stream("rotate-call", 132))])),
    vector("explicit-message", tx([lean_proof("a", stream("msg", 40)), lean_proof("a"), verify_self, pay])),
    vector(
        "atomic-batch",
        tx([lean_proof("a"), verify_self, frame(2, flags=4, to=USDC, execution=45000, data=transfer(RECIPIENT, 1)), pay]),
    ),
]
print(json.dumps({"source": f"ethereum/execution-specs {COMMIT}, scripts/fixtures/eels-devnet1-vectors.py", "sponsor": "0x" + SPONSOR.hex(), "vectors": vectors}, indent=2))
