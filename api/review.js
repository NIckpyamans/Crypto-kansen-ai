import { readContext, sourceFresh } from "../lib/source-context.js";
import { requireCron } from '../lib/security.js';
import { loadState } from '../lib/store.js';
import { initialLedger } from '../lib/paper.js';
import { paperReview } from '../lib/review.js';
export default async function handler(request, response) {
  if (!requireCron(request,response)) return;
  response.setHeader('Cache-Control','private, no-store');
  if (request.method !== 'GET') return response.status(405).json({error:'method_not_allowed'});
  try {
    const [state, context] = await Promise.all([loadState(initialLedger), readContext()]);
    const sourceStatus = Object.fromEntries(Object.entries(context?.sources || {}).map(([k,r])=>[k,{fetchedAt:r.fetchedAt,attemptedAt:r.attemptedAt,error:r.error,fresh:sourceFresh(r,Date.now())}]));
    return response.status(200).json({...paperReview(state),sourceContext:{attemptedAt:context?.attemptedAt,sourceStatus,
      news:context?.news||[],trending:context?.sources?.trending?.data||[],sectors:context?.sources?.sectors?.data||[],budget:context?.coingeckoBudget}});
  }
  catch { return response.status(503).json({error:'paper_review_unavailable'}); }
}
