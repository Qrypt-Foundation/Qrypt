import { LeanPopup } from "./lean-popup"
import { mount } from "./mount"
import { FalconArchive } from "@/routes/falcon-archive"
import { extensionVault } from "@/lib/vault/chrome"
void mount(
  new URLSearchParams(location.search).get("profile") === "falcon" ? (
    <div className="h-full overflow-auto">
      <FalconArchive vault={extensionVault} />
    </div>
  ) : (
    <LeanPopup />
  )
)
