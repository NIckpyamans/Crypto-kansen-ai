import { initialLedger } from '../lib/paper.js';
import { requireOwner } from '../lib/security.js';
import { loadState, storeAvailable } from '../lib/store.js';

// Owner-only raw observations for reproducible offline analysis.
export default async function handler(request,response) {
  if (!requireOwner(request,response)) return;
  if (request.method !== 'GET') return response.status(405).json({error:'method_not_allowed'});
  response.setHeader('Cache-Control','no-store');
  if (!storeAvailable()) return response.status(503).json({error:'persistent_store_missing'});
  try {
    const state=await loadState(initialLedger);
    return response.status(200).json({mode:'paper',liveTrading:false,exportedAt:Date.now(),
      source:'Bitvavo EUR bid/ask; prospective published paper signals',
      research:state.research||null});
  } catch (error) {return response.status(503).json({error:'research_unavailable'});}
}
