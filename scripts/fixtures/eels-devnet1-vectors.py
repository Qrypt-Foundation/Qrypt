"""Hegota devnet-1 frame transaction vectors in Qrypt's shapes, from the execution-specs release the devnet's clients
are tested against: tag tests-hegota-devnet@v1.0.0, unpatched. Every value is computed by that code. The leanSPHINCS
signatures come from py-lean-pq, over public test seeds, and both protocol verifiers of the release judge every proof.

  spikes/hegota-client/devnet1/setup.sh
  ~/.cache/qrypt-hegota-devnet1/execution-specs/.venv/bin/python -I scripts/fixtures/eels-devnet1-vectors.py \
    > scripts/fixtures/hegota-devnet1-eels.json
"""

import hashlib
import json

import py_lean_pq
from ethereum.crypto.hash import keccak256
from ethereum.exceptions import EthereumException
from ethereum.forks.bogota.transactions import decode_transaction, encode_transaction, get_transaction_hash
from ethereum.forks.bogota.transactions import frame_transaction as ft
from ethereum.forks.bogota.vm.gas import GasCosts
from ethereum.forks.bogota.vm.protocol_verifiers import LEANSPHINCS_VERIFIER_ADDRESS as LEAN
from ethereum.forks.bogota.vm.protocol_verifiers import SECP256K1_VERIFIER_ADDRESS as SECP
from ethereum.forks.bogota.vm.protocol_verifiers.leansphincs import leansphincs_verifier
from ethereum.forks.bogota.vm.protocol_verifiers.secp256k1 import secp256k1_verifier
from ethereum.state import Address
from ethereum_types.bytes import Bytes, Bytes0
from ethereum_types.numeric import U64, U256, Uint
from spec256k1 import PrivateKey

RELEASE = "tests-hegota-devnet@v1.0.0 (370d8cba2b165287e5c99c9828ece9e869358d5a)"
SEEDS = {"a": bytes([0x11]) * 32, "b": bytes([0x22]) * 32}
KEYS = {name: py_lean_pq.SphincsSecretKey.from_seed(seed) for name, seed in SEEDS.items()}
SPONSOR_KEY = PrivateKey((2).to_bytes(32, "big"))
SPONSOR = Address(keccak256(SPONSOR_KEY.public_key.format(compressed=False)[1:])[12:])


def stream(label: str, length: int) -> bytes:
    return hashlib.shake_256(b"qrypt-vector:" + label.encode()).digest(length)


SENDER = Address(stream("account", 20))
RECIPIENT = Address(stream("recipient", 20))
USDC = Address(stream("usdc", 20))


def frame(mode, flags=0, to=None, execution=0, state=0, value=0, data=b""):
    return ft.Frame(
        mode=ft.FrameMode(mode),
        flags=ft.FrameFlag(flags),
        to=Bytes0(b"") if to is None else to,
        gas_limits=ft.GasLimits(execution=U64(execution), state=U64(state)),
        value=U256(value),
        data=Bytes(data),
    )


def lean(name, msg=bytes(40), signature=bytes(6772)):
    return frame(3, to=LEAN, execution=23600, data=ft.encode_claim(KEYS[name].public_key, msg) + signature)


def secp(proof=bytes(65)):
    return frame(3, to=SECP, execution=3100, data=ft.encode_claim(bytes(12) + SPONSOR, bytes(32)) + proof)


def transfer(to, amount):
    return bytes.fromhex("a9059cbb") + bytes(12) + to + amount.to_bytes(32, "big")


def tx(frames, nonce=2, max_fee=4 * 10**15, tip=10**9):
    return ft.FrameTransaction(
        chain_id=U64(123456),
        nonce_keys=(),
        nonce=U256(nonce),
        sender=SENDER,
        frames=tuple(frames),
        fees=ft.TransactionFees(max_fee=Uint(max_fee), max_priority_fee_per_gas=Uint(tip)),
        blob_versioned_hashes=(),
    )


def sign(unsigned):
    """Fill every proof frame: py-lean-pq over the resolved message, the sponsor's key over the 32-byte hash."""
    wide = ft.compute_frame_signature_hash_40(unsigned)
    frames = []
    for f in unsigned.frames:
        if f.mode == 3:
            claim = ft.resolve_claim(f.data, wide)
            if f.to == SECP:
                signature = SPONSOR_KEY.sign_recoverable(bytes(claim[34:]))
                f = secp(signature[64:] + signature[:64])
            else:
                name = next(n for n, k in KEYS.items() if k.public_key == claim[2:42])
                f = lean(name, bytes(f.data[42:82]), KEYS[name].sign(bytes(claim[42:])))
        frames.append(f)
    signed = tx(frames)
    assert ft.compute_frame_signature_hash_40(signed) == wide
    return signed


def accepts(f, wide):
    claim = ft.resolve_claim(f.data, wide)
    verifier = secp256k1_verifier if f.to == SECP else leansphincs_verifier
    return verifier(claim + f.data[len(claim) :])


def vector(name, unsigned):
    t = sign(unsigned)
    raw = bytes(encode_transaction(t))
    assert decode_transaction(Bytes(raw)) == t
    validation = ft.validate_frame_transaction(t)
    wide = validation.signature_hash_40
    proofs = [f for f in t.frames if f.mode == 3]
    assert all(accepts(f, wide) for f in proofs), name
    return {
        "name": name,
        "rawTransaction": "0x" + raw.hex(),
        "sigHash": "0x" + ft.compute_frame_signature_hash(t).hex(),
        "wideSigHash": "0x" + wide.hex(),
        "txHash": "0x" + get_transaction_hash(Bytes(raw)).hex(),
        "payloadHash": "0x" + keccak256(raw).hex(),
        "resolvedClaims": ["0x" + ft.resolve_claim(f.data, wide).hex() for f in proofs],
        "intrinsicExecution": str(validation.intrinsic.execution),
        "calldataFloor": str(validation.intrinsic.calldata_floor),
        "maxGas": str(validation.max_gas),
    }


verify_self = frame(1, flags=3, execution=6000)
pay = frame(2, to=RECIPIENT, execution=30000, state=183600, value=10**15)
repay = frame(2, to=USDC, execution=45000, state=97920, data=transfer(SPONSOR, 12345))
sponsored = [secp(), frame(1, flags=2, execution=6000), frame(1, flags=1, to=SPONSOR, execution=5000), repay]
vectors = [
    vector("self-pay", tx([lean("a"), verify_self, pay])),
    vector("station", tx([lean("a"), verify_self, repay, pay])),
    vector("sponsored-usdc", tx([lean("a"), *sponsored, pay])),
    vector("rotation", tx([lean("a"), lean("b"), verify_self, frame(2, execution=30000, data=stream("rotate-call", 132))])),
    vector("explicit-message", tx([lean("a", stream("msg", 40)), lean("a"), verify_self, pay])),
    vector("atomic-batch", tx([lean("a"), verify_self, frame(2, flags=4, to=USDC, execution=45000, data=transfer(RECIPIENT, 1)), pay])),
]

# One step either side of each numeric bound of `validate_frame_transaction`, on frames without a proof to stay short.
EXECUTION_CAP = int(GasCosts.TX_MAX_GAS_LIMIT)
TOTAL_CAP = int(GasCosts.TX_MAX_TOTAL_GAS_LIMIT)
base = int(ft.validate_frame_transaction(tx([verify_self, frame(2, to=RECIPIENT)])).intrinsic.execution) + 6000


def gas(execution, state):
    return tx([verify_self, frame(2, to=RECIPIENT, execution=execution - base, state=state)])


def bound(name, t):
    try:
        ft.validate_frame_transaction(t)
        error = None
    except EthereumException as e:
        error = type(e).__name__
    return {"name": name, "rawTransaction": "0x" + bytes(encode_transaction(t)).hex(), "error": error}


plain = [verify_self, frame(2, to=RECIPIENT)]
bounds = [
    bound("max_fee 2**128 - 1", tx(plain, max_fee=2**128 - 1)),
    bound("max_fee 2**128", tx(plain, max_fee=2**128)),
    bound("max_priority_fee_per_gas 2**128 - 1", tx(plain, tip=2**128 - 1)),
    bound("max_priority_fee_per_gas 2**128", tx(plain, tip=2**128)),
    bound("nonce 2**64 - 2", tx(plain, nonce=2**64 - 2)),
    bound("nonce 2**64 - 1", tx(plain, nonce=2**64 - 1)),
    bound("execution gas at TX_MAX_GAS_LIMIT", gas(EXECUTION_CAP, 0)),
    bound("execution gas over TX_MAX_GAS_LIMIT", gas(EXECUTION_CAP + 1, 0)),
    bound("total gas at TX_MAX_TOTAL_GAS_LIMIT", gas(EXECUTION_CAP, TOTAL_CAP - EXECUTION_CAP)),
    bound("total gas over TX_MAX_TOTAL_GAS_LIMIT", gas(EXECUTION_CAP, TOTAL_CAP - EXECUTION_CAP + 1)),
]
print(
    json.dumps(
        {
            "source": f"ethereum/execution-specs {RELEASE}, scripts/fixtures/eels-devnet1-vectors.py",
            "sponsor": "0x" + SPONSOR.hex(),
            "vectors": vectors,
            "bounds": bounds,
        },
        indent=2,
    )
)
