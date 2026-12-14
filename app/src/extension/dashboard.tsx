import { FalconArchive } from "@/routes/falcon-archive"
import { extensionVault } from "@/lib/vault/chrome"
import { mount } from "./mount"
void mount(<FalconArchive vault={extensionVault} />)
