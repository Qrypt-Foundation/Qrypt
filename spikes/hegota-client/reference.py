"""
Validate raw Qrypt Hegotá transactions with the Ethereum execution-specs
reference client (Bogotá fork, commit 58942c65b3), then execute them.

Each raw transaction is decoded by `decode_transaction`, checked by
`validate_frame_transaction`, its proofs evaluated by the protocol
verifiers, and then executed in order by `process_transaction` in one
block over a prestate. Nothing here is Qrypt code: the Qrypt encoder
runs separately in build.ts, so the two are independent.

Usage: see `--help` and README.md. Prints one JSON report on stdout.
Exit 0 when every transaction is valid and included, 1 when any is
rejected, 2 on bad input.
"""

import argparse
import json
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional

from ethereum.crypto.hash import keccak256
from ethereum.exceptions import EthereumException
from ethereum.forks.bogota import fork as bogota
from ethereum.forks.bogota import vm
from ethereum.forks.bogota.blocks import decode_receipt
from ethereum.forks.bogota.state_tracker import (
    TransactionState,
    get_account,
    get_code,
)
from ethereum.forks.bogota.transactions import (
    decode_transaction,
    encode_transaction,
    get_transaction_hash,
)
from ethereum.forks.bogota.transactions.frame_transaction import (
    FrameMode,
    FrameTransaction,
    compute_frame_signature_hash,
    compute_frame_transaction_hash,
    resolve_claim,
    resolve_frame_target,
    validate_frame_transaction,
)
from ethereum.forks.bogota.vm.protocol_verifiers import (
    LEANSPHINCS_VERIFIER_ADDRESS,
)
from ethereum.forks.bogota.vm.protocol_verifiers.mapping import (
    PROTOCOL_VERIFIERS,
)
from ethereum.forks.bogota.vm.gas import StateGasCosts
from ethereum.forks.bogota.vm.interpreter import process_top_level
from ethereum.merkle_patricia_trie import trie_get, trie_set
from ethereum_rlp import rlp
from ethereum_spec_tools.forks import Hardfork
from ethereum_spec_tools.loaders.fork_loader import ForkLoad
from ethereum_types.numeric import U64, Uint
from execution_testing.evm_tools.t8n.block_environment import (
    build_block_environment,
)
from execution_testing.test_types import Alloc, Environment

PINNED_COMMIT = "58942c65b3f1e13b4fc513d5a0b0ab22455ae252"

HARNESS_BALANCE = 10**18


def harness_account_code(key: bytes) -> bytes:
    """
    Runtime code of the harness account: approve execution and payment
    when the transaction proves a leanSPHINCS claim by `key` over the
    canonical signature hash, else revert. It is a test fixture, not a
    reviewed Qrypt account template.

        PUSH1 0x08 TXPARAM           msg = SIG_HASH
        PUSH32 key
        PUSH2 0x81a3                 verifier
        HASCLAIM ISZERO PUSH1 fail JUMPI
        PUSH1 3 PUSH0 PUSH0 APPROVE  scope 3, empty return data
      fail:
        JUMPDEST PUSH0 PUSH0 REVERT
    """
    assert len(key) == 32
    verifier = bytes(LEANSPHINCS_VERIFIER_ADDRESS)[-2:]
    body = (
        bytes([0x60, 0x08, 0xB0, 0x7F])
        + key
        + bytes([0x61])
        + verifier
        + bytes([0xB4, 0x15])
    )
    fail = len(body) + 3 + 6
    return (
        body
        + bytes([0x60, fail, 0x57])
        + bytes([0x60, 0x03, 0x5F, 0x5F, 0xAA, 0x00])
        + bytes([0x5B, 0x5F, 0x5F, 0xFD])
    )


def hx(value: bytes) -> str:
    return "0x" + bytes(value).hex()


def read_raw(arg: str) -> bytes:
    text = Path(arg[1:]).read_text() if arg.startswith("@") else arg
    if arg == "-":
        text = sys.stdin.read()
    text = text.strip()
    if text.startswith("{"):
        text = json.loads(text)["raw"]
    if not text.startswith("0x"):
        raise ValueError("raw transaction must be 0x-prefixed hex")
    return bytes.fromhex(text[2:])


def static_report(raw: bytes) -> Dict[str, Any]:
    """Decode and statically check one raw transaction."""
    report: Dict[str, Any] = {"bytes": len(raw)}
    try:
        tx = decode_transaction(raw)
    except Exception as error:  # decoding raises several kinds
        report["decoded"] = False
        report["error"] = f"{type(error).__name__}: {error}"
        return report
    report["decoded"] = True
    if not isinstance(tx, FrameTransaction):
        report["error"] = f"not a frame transaction: {type(tx).__name__}"
        return report
    report["canonical"] = encode_transaction(tx) == raw
    sig_hash = compute_frame_signature_hash(tx)
    report.update(
        chainId=int(tx.chain_id),
        nonce=int(tx.nonce),
        sender=hx(tx.sender),
        sigHash=hx(sig_hash),
        txHash=hx(compute_frame_transaction_hash(tx)),
        trieHash=hx(get_transaction_hash(raw)),
        frames=[
            {
                "mode": FrameMode(frame.mode).name,
                "flags": int(frame.flags),
                "target": hx(resolve_frame_target(tx, frame)),
                "execution": int(frame.gas_limits.execution),
                "state": int(frame.gas_limits.state),
                "value": int(frame.value),
                "dataBytes": len(frame.data),
            }
            for frame in tx.frames
        ],
    )
    try:
        validation = validate_frame_transaction(tx)
        report["static"] = {
            "ok": True,
            "intrinsicExecution": int(validation.intrinsic.execution),
            "calldataFloor": int(validation.intrinsic.calldata_floor),
            "maxGas": int(validation.max_gas),
        }
    except EthereumException as error:
        report["static"] = {"ok": False, "error": f"{type(error).__name__}: {error}"}
    proofs = []
    for index, frame in enumerate(tx.frames):
        if frame.mode != FrameMode.PROOF or len(frame.data) < 64:
            continue
        verifier = resolve_frame_target(tx, frame)
        key, msg, proof = resolve_claim(frame, sig_hash)
        entry: Dict[str, Any] = {
            "frame": index,
            "verifier": hx(verifier),
            "key": hx(key),
            "msg": hx(msg),
            "msgIsSigHash": frame.data[32:64] == b"\x00" * 32,
            "proofBytes": len(proof),
        }
        protocol = PROTOCOL_VERIFIERS.get(verifier)
        if protocol is not None:
            # verify_claim charges the warm access, then the verifier.
            entry["gasRequired"] = 100 + int(protocol.gas_cost)
            entry["gasCovered"] = (
                int(frame.gas_limits.execution) >= entry["gasRequired"]
            )
            entry["signatureValid"] = protocol.verify(key + msg + proof)
        proofs.append(entry)
    report["proofs"] = proofs
    report["_tx"] = tx
    return report


def harness_alloc(
    txs: List[FrameTransaction],
    account_key: Optional[bytes] = None,
    account_nonce: Optional[int] = None,
) -> Dict[str, Any]:
    """
    Fund each sender and install the harness account keyed by
    `account_key`, or else by the first leanSPHINCS claim over the
    signature hash. The account nonce defaults to the first tx's nonce.
    """
    alloc: Dict[str, Any] = {}
    for tx in txs:
        sender = hx(tx.sender)
        if sender in alloc:
            continue
        code = b"" if account_key is None else harness_account_code(account_key)
        for frame in tx.frames if account_key is None else ():
            if (
                frame.mode == FrameMode.PROOF
                and resolve_frame_target(tx, frame) == LEANSPHINCS_VERIFIER_ADDRESS
                and frame.data[32:64] == b"\x00" * 32
            ):
                code = harness_account_code(bytes(frame.data[0:32]))
                break
        alloc[sender] = {
            "nonce": hex(int(tx.nonce) if account_nonce is None else account_nonce),
            "balance": hex(HARNESS_BALANCE),
            "code": hx(code),
            "storage": {},
        }
    return alloc


DEFAULT_ENV = {
    "currentCoinbase": "0x" + "c0" * 20,
    "currentNumber": "0x1",
    "currentTimestamp": "0x6553f100",
    "currentGasLimit": hex(60_000_000),
    "currentBaseFee": "0x7",
    "currentExcessBlobGas": "0x0",
    "currentRandom": "0x0",
    "slotNumber": "0x1",
}


def account_json(state: TransactionState, address: Any) -> Dict[str, Any]:
    account = get_account(state, address)
    return {
        "nonce": int(account.nonce),
        "balance": str(int(account.balance)),
        "codeHash": hx(account.code_hash),
        "codeBytes": len(get_code(state, account.code_hash)),
    }


def execute(
    txs: List[FrameTransaction],
    alloc_json: Dict[str, Any],
    env_json: Dict[str, Any],
    chain_id: int,
    calls: Optional[List[Any]] = None,
    results_calls: Optional[List[Dict[str, Any]]] = None,
) -> List[Dict[str, Any]]:
    """
    Execute `txs` in order in one block, as t8n does, and report each.
    Then run each of `calls` (to, data) as a static call over the
    resulting state, appending its report to `results_calls`.
    """
    calls = calls or []
    results_calls = results_calls if results_calls is not None else []
    fork = ForkLoad(Hardfork.by_short_name("bogota"))
    pre = Alloc.model_validate(alloc_json)
    env = Environment.model_validate(env_json)
    block_env = build_block_environment(
        fork=fork, env=env, pre_state=pre, chain_id=U64(chain_id), state_test=True
    )
    block_output = vm.BlockOutput()
    touched = {bytes.fromhex(a[2:]) for a in alloc_json} | {
        bytes(block_env.coinbase)
    }
    results = []
    included = 0
    for position, tx in enumerate(txs):
        touched.update(bytes(resolve_frame_target(tx, f)) for f in tx.frames)
        before = TransactionState(parent=block_env.state)
        snapshot = {hx(a): account_json(before, a) for a in sorted(touched)}
        result: Dict[str, Any] = {"position": position}
        try:
            bogota.process_transaction(block_env, block_output, tx, Uint(included))
        except EthereumException as error:
            trie_set(block_output.transactions_trie, rlp.encode(Uint(included)), None)
            result["included"] = False
            result["error"] = f"{type(error).__name__}: {error}"
            results.append(result)
            continue
        key = rlp.encode(Uint(included))
        included += 1
        receipt = decode_receipt(trie_get(block_output.receipts_trie, key))
        result["included"] = True
        result["receipt"] = {
            "cumulativeGasUsed": int(receipt.cumulative_gas_used),
            "payer": hx(receipt.payer),
            "frames": [
                {
                    "status": int(f.status),
                    "executionGasUsed": int(f.gas_used.execution),
                    "stateGasUsed": int(f.gas_used.state),
                    "logs": len(f.logs),
                    "logTopics": [[hx(t) for t in log.topics] for log in f.logs],
                }
                for f in receipt.frame_receipts
            ],
        }
        after = TransactionState(parent=block_env.state)
        diff = {}
        for address in sorted(touched):
            new = account_json(after, address)
            old = snapshot[hx(address)]
            if new != old:
                diff[hx(address)] = {"before": old, "after": new}
        result["stateDiff"] = diff
        failed = [i for i, f in enumerate(receipt.frame_receipts) if int(f.status) != 1]
        result["allFramesSucceeded"] = not failed
        if failed:
            result["error"] = "; ".join(f"frame {i} status 0" for i in failed)
        results.append(result)
    for call in calls:
        results_calls.append(static_call(block_env, *call))
    return results


CALL_ORIGIN = bytes.fromhex("000000000000000000000000000000000000ca11")


def static_call(block_env: Any, to: bytes, data: bytes) -> Dict[str, Any]:
    """
    An eth_call equivalent over the post-block state: a top-level call
    from 0x…ca11 in an ordinary (non-frame) transaction context, whose
    state changes are discarded.
    """
    from ethereum_types.numeric import U256
    from ethereum.forks.bogota.fork_types import ExecutionGas, StateGas
    from ethereum.state import Address

    state = TransactionState(parent=block_env.state)
    gas = ExecutionGas(Uint(30_000_000))
    tx_env = vm.TransactionEnvironment(
        origin=Address(CALL_ORIGIN),
        gas_limit=gas,
        effective_gas_price=block_env.base_fee_per_gas,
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
        top_level_context=vm.TopLevelContext(
            recipient=Address(to), is_create=False, data=data, value=U256(0)
        ),
        frame_context=None,
    )
    output = process_top_level(block_env, tx_env)
    return {
        "to": hx(to),
        "data": hx(data),
        "success": output.error is None,
        "error": None if output.error is None else type(output.error).__name__,
        "returnData": hx(output.return_data),
    }


def main() -> int:
    parser = argparse.ArgumentParser(
        description=f"Execution-specs {PINNED_COMMIT[:10]} reference check of raw Hegotá txs"
    )
    parser.add_argument(
        "raw",
        nargs="+",
        help="0x hex, @file (hex or JSON with a 'raw' field), or - for stdin",
    )
    parser.add_argument("--alloc", help="prestate JSON (t8n alloc); default: harness")
    parser.add_argument("--env", help="block env JSON (t8n env); default: built-in")
    parser.add_argument("--chain-id", type=int, help="default: first tx's chain id")
    parser.add_argument("--account-key", help="harness: claim key (hex32) the account accepts")
    parser.add_argument("--account-nonce", type=int, help="harness: account nonce")
    parser.add_argument("--static-only", action="store_true", help="skip execution")
    parser.add_argument(
        "--call",
        action="append",
        default=[],
        help="after execution, eth_call-equivalent TO:0xDATA from 0x..ca11 (repeatable)",
    )
    args = parser.parse_args()

    try:
        raws = [read_raw(arg) for arg in args.raw]
    except (OSError, ValueError, KeyError) as error:
        print(f"bad input: {error}", file=sys.stderr)
        return 2

    reports = [static_report(raw) for raw in raws]
    txs = [r.pop("_tx") for r in reports if "_tx" in r]
    output: Dict[str, Any] = {
        "client": "ethereum/execution-specs",
        "commit": PINNED_COMMIT,
        "fork": "bogota",
        "transactions": reports,
    }
    ok = all(
        r.get("decoded")
        and r.get("canonical")
        and r.get("static", {}).get("ok")
        for r in reports
    )
    if not args.static_only and len(txs) == len(reports) and all(
        r["static"]["ok"] for r in reports
    ):
        alloc = (
            json.loads(Path(args.alloc).read_text())
            if args.alloc
            else harness_alloc(
                txs,
                bytes.fromhex(args.account_key.removeprefix("0x")) if args.account_key else None,
                args.account_nonce,
            )
        )
        env = json.loads(Path(args.env).read_text()) if args.env else DEFAULT_ENV
        chain_id = args.chain_id if args.chain_id is not None else int(txs[0].chain_id)
        output["prestate"] = {"file": args.alloc} if args.alloc else {"harness": alloc}
        output["chainId"] = chain_id
        call_specs = []
        for spec in args.call:
            to, _, data = spec.partition(":")
            call_specs.append(
                (bytes.fromhex(to.removeprefix("0x")), bytes.fromhex(data.removeprefix("0x")))
            )
        call_reports: List[Dict[str, Any]] = []
        output["execution"] = execute(txs, alloc, env, chain_id, call_specs, call_reports)
        if call_specs:
            output["calls"] = call_reports
        ok = ok and all(
            r["included"] and r["allFramesSucceeded"] for r in output["execution"]
        )
    elif not args.static_only:
        output["execution"] = "skipped: static validation failed"
    output["valid"] = bool(ok)
    print(json.dumps(output, indent=2))
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
