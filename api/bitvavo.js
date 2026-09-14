import { accountSnapshot } from "../lib/bitvavo-account.js";
import { requireOwner, requireCron } from "../lib/security.js";
export default async function handler(request, response) {
  response.setHeader("Cache-Control", "private, no-store");
  const diagnostic = request.headers?.authorization?.startsWith("Bearer ");
  if (!(diagnostic ? requireCron(request, response) : requireOwner(request, response))) return;
  if (request.method !== "GET") return response.status(405).json({error:"method_not_allowed"});
  try {
    const data = await accountSnapshot();
    return response.status(200).json(diagnostic
      ? {connected:true, liveTrading:false, checkedAt:data.checkedAt, balancesReadable:true,
          ordersReadable:data.orders !== null, ordersError:data.ordersError}
      : data);
  } catch (error) {
    return response.status(503).json({connected:false, liveTrading:false, error:error.message});
  }
}

