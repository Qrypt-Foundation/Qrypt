import { LeanConnect } from "@/routes/lean-connect"
import { useMemo } from "react"
import { extensionChannel } from "@/lib/connect/channel"
import { mount } from "./mount"

/** The dapp approval window. A locked wallet asks for the password first, then shows the request. */
function Approve() {
  const channel = useMemo(() => {
    const rid = new URLSearchParams(window.location.search).get("rid")
    return rid ? extensionChannel(rid) : null
  }, [])
  return <LeanConnect channel={channel} />
}
void mount(<Approve />)
