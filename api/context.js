import { requireOwner } from '../lib/security.js';
import { readContext } from '../lib/source-context.js';
export default async function handler(request,response) {
  if (!requireOwner(request,response)) return;
  if (request.method !== 'GET') return response.status(405).json({error:'method_not_allowed'});
  response.setHeader('Cache-Control','no-store');
  const context=await readContext();
  return response.status(context?200:503).json({mode:'paper',liveTrading:false,context});
}
