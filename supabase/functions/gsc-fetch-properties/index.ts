import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.7";
import { getCorsHeaders } from '../_shared/cors.ts';
import { openOAuthTokens } from '../_shared/oauth-credentials.ts';
import { getErrorMessage } from '../_shared/errorHelpers.ts';
import { requireAuth } from '../_shared/auth.ts';
import { errorStatus } from '../_shared/http-error.ts';

/**
 * Fetch Google Search Console Properties
 * Retrieves list of GSC properties (websites) for authenticated user
 */

interface GSCProperty {
  siteUrl: string;
  permissionLevel: string;
}

serve(async (req) => {
  const corsHeaders = getCorsHeaders(req.headers.get('origin'));

  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    // Initialize Supabase
    const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
    const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const supabase = createClient(SUPABASE_URL!, SUPABASE_SERVICE_ROLE_KEY!);

    // Securely authenticate user with JWT verification
    let userId = null;
    try {
      const user = await requireAuth(req, supabase);
      userId = user.id;
    } catch (e) {
      console.error('Failed to authenticate user:', e);
      return new Response(
        JSON.stringify({ error: 'Authentication required' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    console.log(`Fetching GSC properties for user: ${userId}`);

    // Get OAuth credentials from database
    const { data: storedCredentials, error: credError } = await supabase
      .from('gsc_oauth_credentials')
      .select('id, access_token, refresh_token, expires_at')
      .eq('user_id', userId)
      .maybeSingle();

    // US-703: tokens are stored sealed; one that will not open means reconnect.
    let credentials = null;
    if (storedCredentials) {
      try {
        credentials = await openOAuthTokens('gsc_oauth_credentials', storedCredentials);
      } catch (e) {
        console.error('[gsc_oauth_credentials] stored token did not open; the account must be reconnected:', e instanceof Error ? e.message : e);
      }
    }

    if (credError || !credentials) {
      return new Response(
        JSON.stringify({
          error: 'Google Search Console not connected. Please authenticate first.',
          needsAuth: true
        }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Check if token is expired
    const expiresAt = new Date(credentials.expires_at);
    if (expiresAt < new Date()) {
      console.log('Access token expired, needs refresh');
      return new Response(
        JSON.stringify({
          error: 'Access token expired. Please re-authenticate.',
          needsAuth: true
        }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Fetch properties from Google Search Console API
    const gscResponse = await fetch(
      'https://www.googleapis.com/webmasters/v3/sites',
      {
        headers: {
          'Authorization': `Bearer ${credentials.access_token}`,
          'Content-Type': 'application/json',
        },
      }
    );

    if (!gscResponse.ok) {
      const errorText = await gscResponse.text();
      console.error('GSC API error:', errorText);

      if (gscResponse.status === 401) {
        return new Response(
          JSON.stringify({
            error: 'Invalid or expired token. Please re-authenticate.',
            needsAuth: true
          }),
          { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }

      throw new Error(`GSC API error: ${gscResponse.status} - ${errorText}`);
    }

    const data = await gscResponse.json();
    const properties: GSCProperty[] = data.siteEntry || [];

    console.log(`Found ${properties.length} GSC properties`);

    // Save or update properties in database
    for (const property of properties) {
      const { error: upsertError } = await supabase
        .from('gsc_properties')
        // US-201: this upsert also sent `site_url` (a duplicate of
        // property_url under a name the table does not have) and
        // `last_sync_at` (the column is last_synced_at, and discovering a
        // property is not a data sync anyway). PostgREST rejected the whole
        // statement, so gsc-fetch-properties has never saved a property — which
        // is why gsc-sync-data always answered "No verified GSC property
        // found". The Search Console integration was dead end to end.
        .upsert({
          user_id: userId,
          property_url: property.siteUrl,
          permission_level: property.permissionLevel,
          is_verified: property.permissionLevel !== 'siteUnverifiedUser',
        }, {
          onConflict: 'user_id,property_url',
        });

      if (upsertError) {
        console.error('Error saving property:', upsertError);
      }
    }

    return new Response(
      JSON.stringify({
        success: true,
        properties: properties.map(p => ({
          siteUrl: p.siteUrl,
          permissionLevel: p.permissionLevel,
          isVerified: p.permissionLevel !== 'siteUnverifiedUser',
        })),
        count: properties.length,
      }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );

  } catch (error) {
    console.error('Error fetching GSC properties:', error);
    return new Response(
      JSON.stringify({ error: getErrorMessage(error) }),
      { status: errorStatus(error), headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
