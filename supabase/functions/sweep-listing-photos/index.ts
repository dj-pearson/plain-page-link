/**
 * Removes listing photos that nothing uses (US-462). Service role only. Run by
 * hand; nothing schedules it.
 *
 *   GET, or POST {}         reports what it would remove, and removes nothing
 *   POST {"delete": true}   removes it, if LISTING_PHOTO_SWEEP_LIVE is `true`
 *
 * The rules are in sweep.ts.
 */
import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.7';
import { isServiceRoleRequest } from '../_shared/service-auth.ts';
import { errorResponse, successResponse } from '../_shared/response.ts';
import { parseSweepRequest, supabaseSweepStore, sweepListingPhotos } from './sweep.ts';

serve(async (req) => {
  if (!isServiceRoleRequest(req)) return errorResponse('Unauthorized', 'UNAUTHORIZED', req, 401);

  const asked = parseSweepRequest(req.method, await req.text(), Deno.env.get('LISTING_PHOTO_SWEEP_LIVE'));
  if ('error' in asked) return errorResponse(asked.error, 'REQUEST_VALIDATION_FAILED', req, asked.status);

  try {
    const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
    return successResponse(await sweepListingPhotos(supabaseSweepStore(db), { now: new Date(), remove: asked.remove }), req);
  } catch (error) {
    // Only the service role gets here, so it is told what went wrong.
    const reason = error instanceof Error ? error.message : String(error);
    console.error('[sweep-listing-photos] stopped:', reason);
    return errorResponse(`The sweep stopped: ${reason}`, 'INTERNAL_SERVER_ERROR', req, 500);
  }
});
