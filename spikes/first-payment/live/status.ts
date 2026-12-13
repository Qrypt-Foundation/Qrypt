import { profiles } from "./profile.ts"
import { load } from "./local.ts"
import { head, state } from "./network.ts"
const tip = await head()
console.log("Block", Number(tip.number))
for (const profile of profiles) console.log(profile, await state(await load(profile), tip.number))
