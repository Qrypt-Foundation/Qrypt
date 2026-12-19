"""
Qrypt account v3 in the execution-specs reference client, at PR #4209's
head with eels.patch (EIP-8141 master d2bd6d42 plus EIPs #12932).

Every transaction is built from the reference client's own types
(`FrameTransaction`, `Frame`, `FeeMarketTransaction`), hashed with its
`compute_frame_signature_hash_40`, signed with py-lean-pq 0.25.0
(leanSPHINCS 160-bit), and each signature is checked again with the
pure-Python `verify` of lean-sphincs 27c690a43. Only the account's bytes
and calldata come from Qrypt (`ARTIFACTS.json`, written by account-v3.ts).
The steps run in order in one block; this script reports facts and
account-v3.ts judges them.

    account_v3.py keys                -> {"A": pk, "B": pk, "C": pk}
    account_v3.py run ARTIFACTS.json  -> one JSON report on stdout

Public test seeds only. Never fund any address printed here.
"""

import hashlib
import json
import os
import sys
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

import py_lean_pq
from ethereum.crypto.hash import keccak256
from ethereum.exceptions import EthereumException
from ethereum.forks.bogota import fork as bogota
from ethereum.forks.bogota import vm
from ethereum.forks.bogota.blocks import decode_receipt
from ethereum.forks.bogota.fork_types import ExecutionGas, StateGas
from ethereum.forks.bogota.state_tracker import (
    TransactionState,
    get_account,
    get_code,
    get_storage,
)
from ethereum.forks.bogota.transactions import (
    FeeMarketTransaction,
    decode_transaction,
    encode_transaction,
    signing_hash_1559,
)
from ethereum.forks.bogota.transactions.frame_transaction import (
    Frame,
    FrameFlag,
    FrameMode,
    FrameTransaction,
    GasLimits,
    TransactionFees,
    compute_frame_signature_hash_40,
    validate_frame_transaction,
)
from ethereum.forks.bogota.vm.gas import GasCosts, StateGasCosts
from ethereum.forks.bogota.vm.interpreter import process_top_level
from ethereum.merkle_patricia_trie import trie_get, trie_set
from ethereum.state import Address
from ethereum_rlp import rlp
from ethereum_spec_tools.forks import Hardfork
from ethereum_spec_tools.loaders.fork_loader import ForkLoad
from ethereum_types.bytes import Bytes, Bytes0, Bytes32
from ethereum_types.numeric import U64, U256, Uint
from execution_testing.evm_tools.t8n.block_environment import (
    build_block_environment,
)
from execution_testing.test_types import Alloc, Environment
from spec256k1 import PrivateKey

CACHE = Path(
    os.environ.get(
        "QRYPT_HEGOTA_DEVNET1_CACHE",
        Path.home() / ".cache" / "qrypt-hegota-devnet1",
    )
)
sys.path.insert(0, str(CACHE / "lean-sphincs" / "evm"))
import sphincs as lean_sphincs_reference  # noqa: E402

SEEDS = {"A": bytes([0x11]) * 32, "B": bytes([0x22]) * 32, "C": bytes([0x33]) * 32}
# lean-sphincs #117 (wallet/key-derivation.md): "abandon x23 art", m/44'/1272979177'/0'/0'/0', profile 10.
VECTOR_SEED = bytes.fromhex("ad9076460962590fbd4e39a37898910797be2eec6f54bbb63e0e3ade003e9b31")
VECTOR_PK = bytes.fromhex(
    "356e036346283a7a775fce6000660fae57caa28a0eb83c7389e31ed651ff0bd4dd4e9227bbd63004"
)

CHAIN_ID = 1337
LEANSPHINCS_VERIFIER = Address(bytes.fromhex("00" * 18 + "81a3"))
DEPLOYER = Address(bytes.fromhex("4e59b44847b379578588920ca78fbf26c0b4956c"))
# The canonical Arachnid deterministic-deployment proxy runtime.
DEPLOYER_RUNTIME = bytes.fromhex(
    "7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe03601600081602082378035828234f58015156039578182fd5b8082525050506014600cf3"
)
DEPLOYER_CODE_HASH = "2fa86add0aed31f33a762c9d88e807c475bd51d0f52bd0955754b2608f7e4989"
OPERATOR_KEY = bytes.fromhex("45a915e4d060149eb4365960e6a7a45f334393093061116b197e3240065ff2d8")
# Approves whatever scope its frame allows: a sponsor and an outsider for the tests. Not a wallet.
PERMISSIVE_CODE = bytes.fromhex("6006600ab0b35f5faa")
PAYER = Address(bytes.fromhex("00" * 18 + "9a9e"))
OUTSIDER = Address(bytes.fromhex("00" * 18 + "0b0b"))
RECIPIENT = Address(bytes.fromhex("00" * 18 + "beef"))
CALL_ORIGIN = Address(bytes.fromhex("00" * 18 + "ca11"))
ETH = 10**18
BASE_FEE = 7
FEE_PER_GAS = 8

PROOF_GAS = int(GasCosts.WARM_ACCESS + GasCosts.PROTOCOL_VERIFIER_LEANSPHINCS)
SIGNATURE_BYTES = 6772
KEY_BYTES = 40
MSG_BYTES = 40


def hx(value: bytes) -> str:
    return "0x" + bytes(value).hex()


def unhex(value: str) -> bytes:
    return bytes.fromhex(value.removeprefix("0x"))


def secret_key(name: str) -> "py_lean_pq.SphincsSecretKey":
    return py_lean_pq.SphincsSecretKey.from_seed(SEEDS[name])


def operator_address() -> Address:
    public = PrivateKey(OPERATOR_KEY).public_key.format(compressed=False)[1:]
    return Address(keccak256(public)[12:])


def claim(pk: bytes, msg: bytes = bytes(MSG_BYTES)) -> bytes:
    return bytes([len(pk), len(msg)]) + pk + msg


def frame(
    mode: FrameMode,
    to: Optional[Address],
    execution: int,
    data: bytes = b"",
    flags: int = 0,
    state: int = 0,
    value: int = 0,
) -> Frame:
    return Frame(
        mode=mode,
        flags=FrameFlag(flags),
        to=Bytes0(b"") if to is None else to,
        gas_limits=GasLimits(execution=U64(execution), state=U64(state)),
        value=U256(value),
        data=Bytes(data),
    )


def proof(signer: str, msg: bytes = bytes(MSG_BYTES)) -> Tuple[str, bytes, Frame]:
    pk = secret_key(signer).public_key
    placeholder = claim(pk, msg) + bytes(SIGNATURE_BYTES)
    return signer, msg, frame(FrameMode.PROOF, LEANSPHINCS_VERIFIER, PROOF_GAS, placeholder)


def frame_tx(
    sender: Address, nonce: int, proofs: List[Tuple[str, bytes, Frame]], rest: List[Frame]
) -> Tuple[FrameTransaction, List[Dict[str, Any]]]:
    """Fix max_fee from the reference max_gas, then sign each proof over its claim."""

    def assemble(frames: List[Frame], max_fee: int) -> FrameTransaction:
        return FrameTransaction(
            chain_id=U64(CHAIN_ID),
            nonce_keys=(),
            nonce=U256(nonce),
            sender=sender,
            frames=tuple(frames),
            fees=TransactionFees(max_fee=Uint(max_fee), max_priority_fee_per_gas=Uint(1)),
            blob_versioned_hashes=(),
        )

    frames = [p[2] for p in proofs] + rest
    unsigned = assemble(frames, 0)
    max_gas = int(validate_frame_transaction(unsigned).max_gas)
    unsigned = assemble(frames, max_gas * FEE_PER_GAS)
    sig_hash_40 = bytes(compute_frame_signature_hash_40(unsigned))
    signed_frames = list(frames)
    checks = []
    for index, (signer, msg, placeholder) in enumerate(proofs):
        message = sig_hash_40 if msg == bytes(MSG_BYTES) else msg
        key = secret_key(signer)
        signature = key.sign(message)
        assert len(signature) == SIGNATURE_BYTES
        checks.append(
            {
                "frame": index,
                "signer": signer,
                "messageIsSigHash40": message == sig_hash_40,
                "referenceVerify": lean_sphincs_reference.verify(key.public_key, message, signature),
            }
        )
        data = claim(key.public_key, msg) + signature
        signed_frames[index] = frame(FrameMode.PROOF, LEANSPHINCS_VERIFIER, PROOF_GAS, data)
    tx = assemble(signed_frames, max_gas * FEE_PER_GAS)
    assert bytes(compute_frame_signature_hash_40(tx)) == sig_hash_40
    return tx, checks


def type2_tx(nonce: int, to: Address, data: bytes, value: int, gas: int) -> FeeMarketTransaction:
    unsigned = FeeMarketTransaction(
        chain_id=U64(CHAIN_ID),
        nonce=U256(nonce),
        max_priority_fee_per_gas=Uint(1),
        max_fee_per_gas=Uint(FEE_PER_GAS),
        gas=Uint(gas),
        to=to,
        value=U256(value),
        data=Bytes(data),
        access_list=(),
        y_parity=U256(0),
        r=U256(0),
        s=U256(0),
    )
    signature = PrivateKey(OPERATOR_KEY).sign_recoverable(bytes(signing_hash_1559(unsigned)))
    return FeeMarketTransaction(
        **{
            **{f: getattr(unsigned, f) for f in unsigned.__dataclass_fields__},
            "y_parity": U256(signature[64]),
            "r": U256.from_be_bytes(signature[0:32]),
            "s": U256.from_be_bytes(signature[32:64]),
        }
    )


class Chain:
    """One block over an explicit prestate: transactions in order, then eth_call-style reads."""

    def __init__(self, alloc: Dict[str, Any]) -> None:
        env = Environment.model_validate(
            {
                "currentCoinbase": "0x" + "c0" * 20,
                "currentNumber": "0x1",
                "currentTimestamp": "0x6553f100",
                "currentGasLimit": hex(60_000_000),
                "currentBaseFee": hex(BASE_FEE),
                "currentExcessBlobGas": "0x0",
                "currentRandom": "0x0",
                "slotNumber": "0x1",
            }
        )
        self.block_env = build_block_environment(
            fork=ForkLoad(Hardfork.by_short_name("bogota")),
            env=env,
            pre_state=Alloc.model_validate(alloc),
            chain_id=U64(CHAIN_ID),
            state_test=True,
        )
        self.block_output = vm.BlockOutput()
        self.included = 0

    def state(self) -> TransactionState:
        return TransactionState(parent=self.block_env.state)

    def nonce(self, address: Address) -> int:
        return int(get_account(self.state(), address).nonce)

    def account(self, address: Address, slots: List[bytes] = ()) -> Dict[str, Any]:
        state = self.state()
        account = get_account(state, address)
        return {
            "nonce": int(account.nonce),
            "balance": str(int(account.balance)),
            "code": hx(get_code(state, account.code_hash)),
            "storage": {hx(s): hx(get_storage(state, address, Bytes32(s)).to_be_bytes32()) for s in slots},
        }

    def send(self, tx: Any) -> Dict[str, Any]:
        raw = encode_transaction(tx)
        raw = raw if isinstance(raw, bytes) else rlp.encode(raw)
        decoded = decode_transaction(raw)
        result: Dict[str, Any] = {"canonical": encode_transaction(decoded) == encode_transaction(tx)}
        if isinstance(decoded, FrameTransaction):
            validation = validate_frame_transaction(decoded)
            result["sigHash40"] = hx(compute_frame_signature_hash_40(decoded))
            result["maxGas"] = int(validation.max_gas)
            result["intrinsicExecution"] = int(validation.intrinsic.execution)
            result["calldataFloor"] = int(validation.intrinsic.calldata_floor)
            result["frames"] = [
                {"mode": FrameMode(f.mode).name, "flags": int(f.flags), "dataBytes": len(f.data)}
                for f in decoded.frames
            ]
        cumulative = int(self.block_output.cumulative_gas_used)
        try:
            bogota.process_transaction(self.block_env, self.block_output, decoded, Uint(self.included))
        except EthereumException as error:
            trie_set(self.block_output.transactions_trie, rlp.encode(Uint(self.included)), None)
            result["included"] = False
            result["error"] = f"{type(error).__name__}: {error}"
            return result
        receipt = decode_receipt(trie_get(self.block_output.receipts_trie, rlp.encode(Uint(self.included))))
        self.included += 1
        result["included"] = True
        result["gasUsed"] = int(receipt.cumulative_gas_used) - cumulative
        if hasattr(receipt, "frame_receipts"):
            result["payer"] = hx(receipt.payer)
            result["receiptFrames"] = [
                {
                    "status": int(f.status),
                    "executionGasUsed": int(f.gas_used.execution),
                    "stateGasUsed": int(f.gas_used.state),
                    "logTopics": [[hx(t) for t in log.topics] for log in f.logs],
                }
                for f in receipt.frame_receipts
            ]
        else:
            result["succeeded"] = bool(receipt.succeeded)
        return result

    def call(self, to: Address, data: bytes) -> Dict[str, Any]:
        state = self.state()
        gas = ExecutionGas(Uint(30_000_000))
        tx_env = vm.TransactionEnvironment(
            origin=CALL_ORIGIN,
            gas_limit=gas,
            effective_gas_price=self.block_env.base_fee_per_gas,
            execution_gas_grant=gas,
            state_gas_reservoir=StateGas(StateGasCosts.STORAGE_SET * Uint(16)),
            calldata_floor=Uint(0),
            access_list_addresses=set(),
            access_list_storage_keys=set(),
            accounts_with_paid_writes=set(),
            state=state,
            blob_versioned_hashes=(),
            authorizations=(),
            index_in_block=None,
            tx_hash=None,
            top_level_context=vm.TopLevelContext(recipient=to, is_create=False, data=Bytes(data), value=U256(0)),
            frame_context=None,
        )
        output = process_top_level(self.block_env, tx_env)
        return {
            "success": output.error is None,
            "error": None if output.error is None else type(output.error).__name__,
            "returnData": hx(output.return_data),
        }


def keys() -> Dict[str, Any]:
    return {name: hx(secret_key(name).public_key) for name in SEEDS}


def vector_check() -> Dict[str, Any]:
    key = py_lean_pq.SphincsSecretKey.from_seed(VECTOR_SEED)
    message = bytes(range(MSG_BYTES))
    signature = key.sign(message)
    tampered = bytearray(signature)
    tampered[100] ^= 1
    return {
        "derivedPkMatchesLeanSphincs117": key.public_key == VECTOR_PK,
        "referenceAcceptsBindingSignature": lean_sphincs_reference.verify(key.public_key, message, signature),
        "referenceRejectsTamperedSignature": not lean_sphincs_reference.verify(key.public_key, message, bytes(tampered)),
        "referenceParameters": {"N": lean_sphincs_reference.N, "SIG": lean_sphincs_reference.SIG, "MSG_LEN": lean_sphincs_reference.MSG_LEN},
    }


def run(artifacts: Dict[str, Any]) -> Dict[str, Any]:
    account = Address(unhex(artifacts["address"]))
    calldata = {name: unhex(value) for name, value in artifacts["calldata"].items()}
    slots = [unhex(s) for s in artifacts["slots"]]
    operator = operator_address()
    alloc = {
        hx(DEPLOYER): {"nonce": "0x1", "balance": "0x0", "code": hx(DEPLOYER_RUNTIME), "storage": {}},
        hx(operator): {"nonce": "0x0", "balance": hex(10 * ETH), "code": "0x", "storage": {}},
        hx(account): {"nonce": "0x0", "balance": hex(ETH), "code": "0x", "storage": {}},
        hx(PAYER): {"nonce": "0x0", "balance": hex(ETH), "code": hx(PERMISSIVE_CODE), "storage": {}},
        hx(OUTSIDER): {"nonce": "0x0", "balance": hex(ETH), "code": hx(PERMISSIVE_CODE), "storage": {}},
        hx(RECIPIENT): {"nonce": "0x0", "balance": "0x1", "code": "0x", "storage": {}},
    }
    chain = Chain(alloc)
    deployer_hash = keccak256(DEPLOYER_RUNTIME).hex()
    steps: List[Dict[str, Any]] = []

    def step(name: str, kind: str, run_step: Callable[[], Dict[str, Any]]) -> None:
        entry = {"name": name, "kind": kind, **run_step()}
        entry["after"] = {
            "account": chain.account(account, slots),
            "signer": chain.call(account, calldata["signer"]),
        }
        steps.append(entry)

    def sender_tx(proofs: List[Tuple[str, bytes, Frame]], rest: List[Frame], sender: Address = account) -> Dict[str, Any]:
        tx, checks = frame_tx(sender, chain.nonce(sender), proofs, rest)
        return {**chain.send(tx), "proofChecks": checks}

    verify3 = frame(FrameMode.VERIFY, None, 10_000, flags=3)
    pay = frame(FrameMode.SENDER, RECIPIENT, 30_000, value=1000)
    rotate_b = frame(FrameMode.SENDER, None, 60_000, calldata["rotateToB"])

    step("signer-before-deploy", "call", lambda: chain.call(account, calldata["signer"]))
    step(
        "deploy",
        "type2",
        lambda: chain.send(type2_tx(chain.nonce(operator), DEPLOYER, calldata["deploy"], 0, 3_000_000)),
    )
    step("verify-key-a", "frame", lambda: sender_tx([proof("A")], [verify3, pay]))
    step("wrong-key-c", "frame", lambda: sender_tx([proof("C")], [verify3, pay]))
    step("key-a-over-literal-message", "frame", lambda: sender_tx([proof("A", bytes([0x01]) * MSG_BYTES)], [verify3, pay]))
    step("no-proof", "frame", lambda: sender_tx([], [verify3, pay]))
    step("rotate-without-new-key-proof", "frame", lambda: sender_tx([proof("A")], [verify3, rotate_b]))
    step(
        "outsider-rotate",
        "frame",
        lambda: sender_tx(
            [proof("C")],
            [
                frame(FrameMode.VERIFY, None, 10_000, flags=3),
                frame(FrameMode.SENDER, account, 60_000, calldata["rotateToC"]),
                frame(FrameMode.DEFAULT, account, 60_000, calldata["rotateToC"]),
            ],
            OUTSIDER,
        ),
    )
    step("outsider-rotate-call", "call", lambda: chain.call(account, calldata["rotateToC"]))
    step("outsider-approve-hash-call", "call", lambda: chain.call(account, calldata["approveHash"]))
    step("unknown-selector-call", "call", lambda: chain.call(account, bytes.fromhex("deadbeef")))
    step(
        "rotate-dirty-verifier",
        "frame",
        lambda: sender_tx(
            [proof("A"), proof("B")],
            [verify3, frame(FrameMode.SENDER, None, 60_000, calldata["rotateToBDirtyVerifier"])],
        ),
    )
    step("rotate-a-to-b", "frame", lambda: sender_tx([proof("A"), proof("B")], [verify3, rotate_b]))
    step("old-key-a-after-rotate", "frame", lambda: sender_tx([proof("A")], [verify3, pay]))
    step("new-key-b", "frame", lambda: sender_tx([proof("B")], [verify3, pay]))
    step(
        "sponsored-key-b",
        "frame",
        lambda: sender_tx(
            [proof("B")],
            [
                frame(FrameMode.VERIFY, None, 10_000, flags=2),
                frame(FrameMode.VERIFY, PAYER, 10_000, flags=1),
                pay,
            ],
        ),
    )
    step(
        "approve-hash",
        "frame",
        lambda: sender_tx(
            [proof("B")],
            [verify3, frame(FrameMode.SENDER, None, 30_000, calldata["approveHash"], state=int(StateGasCosts.STORAGE_SET))],
        ),
    )
    step("is-valid-signature-approved", "call", lambda: chain.call(account, calldata["isValidSignatureApproved"]))
    step("is-valid-signature-other", "call", lambda: chain.call(account, calldata["isValidSignatureOther"]))
    step("receive-eth", "type2", lambda: chain.send(type2_tx(chain.nonce(operator), account, b"", 5, 100_000)))

    return {
        "client": "spencer-tb/execution-specs (ethereum/execution-specs PR #4209) + eels.patch",
        "eelsPatchSha256": hashlib.sha256(Path(__file__).with_name("eels.patch").read_bytes()).hexdigest(),
        "pyLeanPq": py_lean_pq.__version__,
        "chainId": CHAIN_ID,
        "deployerCodeHashMatches": deployer_hash == DEPLOYER_CODE_HASH,
        "gasConstants": {
            "frameTxIntrinsic": int(GasCosts.TX_FRAME_INTRINSIC),
            "leanSphincsVerifier": int(GasCosts.PROTOCOL_VERIFIER_LEANSPHINCS),
            "proofFrame": PROOF_GAS,
        },
        "addresses": {
            "account": hx(account),
            "operator": hx(operator),
            "payer": hx(PAYER),
            "outsider": hx(OUTSIDER),
            "recipient": hx(RECIPIENT),
        },
        "vector": vector_check(),
        "steps": steps,
    }


def main() -> int:
    if sys.argv[1:] == ["keys"]:
        print(json.dumps(keys()))
        return 0
    if len(sys.argv) == 3 and sys.argv[1] == "run":
        print(json.dumps(run(json.loads(Path(sys.argv[2]).read_text())), indent=2))
        return 0
    print(__doc__, file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main())
