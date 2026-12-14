"""
Sign a 32-byte digest with the execution-specs reference leanSPHINCS
signer, `execution_testing.LeanSphincsKey` (py-lean-pq 0.23.0b3).

Seeds are public test seeds, such as the upstream tests' 0x11 * 32, and
never a user's key. Prints {"publicKey", "key", "signature"} as JSON;
the signature excludes the public key, matching Qrypt's
`leanProofFrame(publicKey, message, signature)`.

    sign.py <seed hex32> <digest hex32>
"""

import json
import sys

from execution_testing import LeanSphincsKey


def main() -> None:
    seed, digest = (bytes.fromhex(a.removeprefix("0x")) for a in sys.argv[1:3])
    assert len(seed) == 32 and len(digest) == 32, "seed and digest are 32 bytes"
    signer = LeanSphincsKey(seed)
    proof = signer.sign_message(digest)
    public_key = bytes(signer.public_key)
    assert proof[: len(public_key)] == public_key
    print(
        json.dumps(
            {
                "publicKey": "0x" + public_key.hex(),
                "key": "0x" + bytes(signer).hex(),
                "signature": "0x" + bytes(proof[len(public_key) :]).hex(),
            }
        )
    )


if __name__ == "__main__":
    main()
