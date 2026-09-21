import { requireCron } from '../lib/security.js';
import { loadState } from '../lib/store.js';
import { initialLedger } from '../lib/paper.js';
import { paperReview } from '../lib/review.js';
export default async function handler(request, response) {
  if (!requireCron(request,response)) return;
  response.setHeader('Cache-Control','private, no-store');
  if (request.method !== 'GET') return response.status(405).json({error:'method_not_allowed'});
  try { return response.status(200).json(paperReview(await loadState(initialLedger))); }
  catch { return response.status(503).json({error:'paper_review_unavailable'}); }
}
