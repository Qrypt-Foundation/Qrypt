import { runSigner, type SignerJob } from "./signer-core"

// One short-lived worker per operation.
self.onmessage = ({ data }: { data: SignerJob }) => self.postMessage(runSigner(data))
