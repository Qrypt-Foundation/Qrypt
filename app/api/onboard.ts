/** Daisugi retired. Hegotá accounts deploy on first spend and pay their own fees. */
export async function POST() {
  return Response.json({error:"Daisugi retired. Hegotá uses self-paid test ETH."},{status:410})
}
