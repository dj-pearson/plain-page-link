-- US-708: what a buyer is looking for, and which of the agent's listings suit.
--
-- The rules, all in listing_buyer_matches() so that a listing's buyers and a
-- buyer's listings are one answer read two ways:
--
--   who          The caller's own open buy-side deals that still have a client.
--                Two deals of one client are one buyer: the better fit is kept,
--                then the deal that moved last.
--   what         The caller's own listings with status 'active' (unset counts
--                as active, as everywhere else in the app). Pending and under
--                contract are spoken for; draft and off-market are not offered.
--   sample data  Left out on both sides.
--   criteria     Blank matches anything. Price limits include both ends. Beds
--                and baths are minimums, compared with bedrooms and bathrooms:
--                beds and baths are rounded, and 2.5 baths is not 3. An area is
--                a city ("Austin", "Austin, TX") or a five-digit zip.
--   not known    A criterion that cannot be compared, because the listing's
--                price is not a number or its bedrooms, type or zip were never
--                filled in, is neither a match nor a refusal. The row comes back
--                with is_match false and a reason naming what was not compared.
--                It is left out only if something else rules it out.
--
-- No function here returns contact details, or anything from the lead but its
-- id, so a client whose lead the plan has since locked reveals nothing new.

ALTER TABLE public.deals
  ADD COLUMN IF NOT EXISTS criteria_min_price numeric(14, 2),
  ADD COLUMN IF NOT EXISTS criteria_max_price numeric(14, 2),
  ADD COLUMN IF NOT EXISTS criteria_min_beds numeric(3, 1),
  ADD COLUMN IF NOT EXISTS criteria_min_baths numeric(3, 1),
  ADD COLUMN IF NOT EXISTS criteria_property_types text[],
  ADD COLUMN IF NOT EXISTS criteria_areas text[];

COMMENT ON COLUMN public.deals.criteria_areas IS
  'US-708: cities ("Austin" or "Austin, TX") and five-digit zips. NULL means anywhere.';

ALTER TABLE public.deals DROP CONSTRAINT IF EXISTS deals_criteria_buyers_only;
ALTER TABLE public.deals ADD CONSTRAINT deals_criteria_buyers_only CHECK (
  side = 'buy'
  OR num_nonnulls(criteria_min_price, criteria_max_price, criteria_min_beds,
                  criteria_min_baths, criteria_property_types, criteria_areas) = 0
);
ALTER TABLE public.deals DROP CONSTRAINT IF EXISTS deals_criteria_numbers;
ALTER TABLE public.deals ADD CONSTRAINT deals_criteria_numbers CHECK (
  (criteria_min_price IS NULL OR criteria_min_price > 0)
  AND (criteria_max_price IS NULL OR criteria_max_price > 0)
  AND (criteria_min_price IS NULL OR criteria_max_price IS NULL OR criteria_min_price <= criteria_max_price)
  AND (criteria_min_beds IS NULL OR criteria_min_beds > 0)
  AND (criteria_min_baths IS NULL OR criteria_min_baths > 0)
);
-- Blank is NULL, never an empty list. The types are the ones the listing forms
-- store (BUYER_PROPERTY_TYPES in src/lib/buyerCriteria.ts, held to this by a test).
ALTER TABLE public.deals DROP CONSTRAINT IF EXISTS deals_criteria_lists;
ALTER TABLE public.deals ADD CONSTRAINT deals_criteria_lists CHECK (
  (criteria_property_types IS NULL OR (
    cardinality(criteria_property_types) BETWEEN 1 AND 6
    AND criteria_property_types <@ ARRAY['single_family', 'condo', 'townhouse', 'multi_family', 'land', 'commercial']::text[]
  ))
  AND (criteria_areas IS NULL OR (
    cardinality(criteria_areas) BETWEEN 1 AND 20
    AND array_position(criteria_areas, NULL) IS NULL
    AND length(array_to_string(criteria_areas, '')) <= 2000
  ))
);

-- ---------------------------------------------------------------------------
-- listings.price is text. This reads it as {lowest, highest}, or NULL.
--
-- Read: "$450,000", "1250000.00", "450k", "$1.2M", "1.2 million", "USD 450,000",
-- and two of those as a range ("$450k - $475k", "1.2-1.4M", "450,000 to 475,000").
-- Not read, because the number would be a guess: "Call for price", "from 450k",
-- "450,000+", "2,500/mo", and anything under 1,000 ("450" may mean 450k).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.parse_listing_price(_price text)
RETURNS numeric[]
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, extensions, pg_temp
AS $function$
DECLARE
  v_amount constant text :=
    '(?:us\$|usd|\$)? ?(\d{1,3}(?:,\d{3})+|\d{1,12})(\.\d+)? ?(k|thousand|m|mm|mil|million)?(?: ?usd)?';
  v_text text := btrim(regexp_replace(lower(_price), '[\s\u00a0]+', ' ', 'g'));
  v_found text[] := regexp_match(v_text, '^' || v_amount || '(?: ?(?:-|–|—|to) ?' || v_amount || ')?$');
  v_low numeric;
  v_high numeric;
BEGIN
  IF v_found IS NULL OR length(v_text) > 60 THEN
    RETURN NULL;
  END IF;
  v_low := (replace(v_found[1], ',', '') || coalesce(v_found[2], ''))::numeric;
  -- "1.2-1.4M" and "450-475k" say the unit once, for both.
  v_low := v_low * CASE left(coalesce(v_found[3], CASE WHEN v_low < 1000 THEN v_found[6] END), 1)
                     WHEN 'k' THEN 1000 WHEN 't' THEN 1000 WHEN 'm' THEN 1000000 ELSE 1 END;
  v_high := v_low;
  IF v_found[4] IS NOT NULL THEN
    v_high := (replace(v_found[4], ',', '') || coalesce(v_found[5], ''))::numeric
              * CASE left(v_found[6], 1)
                  WHEN 'k' THEN 1000 WHEN 't' THEN 1000 WHEN 'm' THEN 1000000 ELSE 1 END;
  END IF;
  IF v_low < 1000 OR v_high < v_low THEN
    RETURN NULL;
  END IF;
  RETURN ARRAY[v_low, v_high];
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.parse_listing_price(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.parse_listing_price(text) TO authenticated, service_role;

-- "St. Louis, MO" as {st louis, mo}; the state is '' when none is given.
CREATE OR REPLACE FUNCTION public.match_city_key(_city text)
RETURNS text[]
LANGUAGE sql
IMMUTABLE
SET search_path = public, extensions, pg_temp
AS $function$
  SELECT ARRAY[
    btrim(regexp_replace(regexp_replace(lower(_city), ',\s*[a-z]{2}\s*$', ''), '[^[:alnum:]]+', ' ', 'g')),
    coalesce(substring(lower(_city) FROM ',\s*([a-z]{2})\s*$'), '')
  ];
$function$;

REVOKE EXECUTE ON FUNCTION public.match_city_key(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.match_city_key(text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- The one matcher. Give a listing for its buyers, a deal for its listings, or
-- neither for every pair. SECURITY INVOKER, so RLS applies as well as the
-- auth.uid() filters; the filters are needed too, since other agents' published
-- listings are readable.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.listing_buyer_matches(
  p_listing_id uuid DEFAULT NULL,
  p_deal_id uuid DEFAULT NULL
)
RETURNS TABLE (
  listing_id uuid,
  deal_id uuid,
  contact_id uuid,
  lead_id uuid,
  client_name text,
  stage text,
  address text,
  price text,
  is_match boolean,
  reason text
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, extensions, pg_temp
AS $function$
  WITH homes AS MATERIALIZED (
    SELECT l.id, l.price, l.bedrooms, l.bathrooms,
           concat_ws(', ', nullif(btrim(l.address), ''), nullif(btrim(l.city), '')) AS address,
           public.parse_listing_price(l.price) AS asking,
           t.type,
           -- Forms and imports store 0 for "not stated"; land really has none.
           coalesce(t.type, '') NOT IN ('land', 'commercial') AS has_rooms,
           substring(l.zip_code FROM '^\s*(\d{5})') AS zip,
           btrim(l.city) AS city,
           k.key[1] AS city_key,
           CASE WHEN btrim(l.state) ~ '^[A-Za-z]{2}$' THEN lower(btrim(l.state)) ELSE k.key[2] END AS state
      FROM public.listings l
      CROSS JOIN LATERAL (SELECT public.match_city_key(l.city) AS key) k
      -- A type no form offers cannot be compared, so it is the same as none.
      LEFT JOIN LATERAL (
        SELECT v AS type FROM regexp_replace(lower(btrim(l.property_type)), '[^a-z]+', '_', 'g') v
         WHERE v IN ('single_family', 'condo', 'townhouse', 'multi_family', 'land', 'commercial')
      ) t ON true
     WHERE l.user_id = auth.uid()
       AND coalesce(l.status, 'active') = 'active'
       AND NOT l.is_sample
       AND (p_listing_id IS NULL OR l.id = p_listing_id)
  ),
  buyers AS MATERIALIZED (
    SELECT d.id, d.contact_id, coalesce(d.lead_id, c.lead_id) AS lead_id, d.stage, d.stage_changed_at,
           concat_ws(' ', c.first_name, c.last_name) AS client_name,
           d.criteria_min_price AS min_price, d.criteria_max_price AS max_price,
           d.criteria_min_beds AS min_beds, d.criteria_min_baths AS min_baths,
           d.criteria_property_types AS types, d.criteria_areas AS areas,
           ARRAY(SELECT left(btrim(a), 5) FROM unnest(d.criteria_areas) a
                  WHERE btrim(a) ~ '^\d{5}(-\d{4})?$') AS zips,
           ARRAY(SELECT (public.match_city_key(a))[1] FROM unnest(d.criteria_areas) WITH ORDINALITY u(a, n)
                  WHERE btrim(a) !~ '^\d{5}(-\d{4})?$' ORDER BY n) AS cities,
           ARRAY(SELECT (public.match_city_key(a))[2] FROM unnest(d.criteria_areas) WITH ORDINALITY u(a, n)
                  WHERE btrim(a) !~ '^\d{5}(-\d{4})?$' ORDER BY n) AS states
      FROM public.deals d
      JOIN public.contacts c ON c.id = d.contact_id AND c.user_id = auth.uid()
     WHERE d.user_id = auth.uid()
       AND d.side = 'buy'
       AND d.status = 'open'
       AND (p_deal_id IS NULL OR d.id = p_deal_id)
       AND NOT EXISTS (
         SELECT 1 FROM public.leads s WHERE s.id IN (d.lead_id, c.lead_id) AND s.is_sample
       )
  ),
  -- Each criterion: true fits, false does not, NULL could not be compared.
  compared AS (
    SELECT h.id AS listing_id, b.id AS deal_id, b.contact_id, b.lead_id, b.client_name, b.stage,
           b.stage_changed_at, h.address, h.price, h.bedrooms, h.bathrooms, h.type, h.zip, h.city,
           b.min_price, b.max_price, b.min_beds, b.min_baths, b.types, b.areas,
           h.zip = ANY (b.zips) AS by_zip,
           CASE
             WHEN b.min_price IS NULL AND b.max_price IS NULL THEN true
             WHEN h.asking IS NULL THEN NULL
             ELSE (b.max_price IS NULL OR h.asking[1] <= b.max_price)
              AND (b.min_price IS NULL OR h.asking[2] >= b.min_price)
           END AS price_fits,
           CASE
             WHEN b.min_beds IS NULL OR h.bedrooms >= b.min_beds THEN true
             WHEN h.bedrooms = 0 AND h.has_rooms THEN NULL
             ELSE false
           END AS beds_fit,
           CASE
             WHEN b.min_baths IS NULL OR h.bathrooms >= b.min_baths THEN true
             WHEN h.bathrooms = 0 AND h.has_rooms THEN NULL
             ELSE false
           END AS baths_fit,
           CASE WHEN b.types IS NULL THEN true ELSE h.type = ANY (b.types) END AS type_fits,
           CASE
             WHEN b.areas IS NULL OR h.zip = ANY (b.zips) THEN true
             WHEN EXISTS (
               SELECT 1 FROM unnest(b.cities, b.states) a(city, state)
                WHERE a.city = h.city_key AND (a.state = '' OR h.state = '' OR a.state = h.state)
             ) THEN true
             WHEN h.zip IS NULL AND cardinality(b.zips) > 0 THEN NULL
             ELSE false
           END AS area_fits
      FROM homes h CROSS JOIN buyers b
  ),
  fitting AS (
    SELECT DISTINCT ON (f.listing_id, f.contact_id) f.*,
           (f.price_fits AND f.beds_fit AND f.baths_fit AND f.type_fits AND f.area_fits) IS TRUE AS is_match
      FROM compared f
     WHERE f.price_fits IS NOT FALSE AND f.beds_fit IS NOT FALSE AND f.baths_fit IS NOT FALSE
       AND f.type_fits IS NOT FALSE AND f.area_fits IS NOT FALSE
     ORDER BY f.listing_id, f.contact_id,
              (f.price_fits AND f.beds_fit AND f.baths_fit AND f.type_fits AND f.area_fits) IS TRUE DESC,
              f.stage_changed_at DESC, f.deal_id
  )
  SELECT f.listing_id, f.deal_id, f.contact_id, f.lead_id, f.client_name, f.stage, f.address, f.price,
         f.is_match,
         coalesce(nullif(concat_ws('; ',
           CASE
             WHEN f.price_fits IS NULL THEN 'Price could not be compared'
             WHEN f.min_price IS NULL AND f.max_price IS NULL THEN NULL
             WHEN f.min_price IS NULL THEN 'Price fits up to ' || to_char(f.max_price, 'FM$999,999,999,999')
             WHEN f.max_price IS NULL THEN 'Price fits ' || to_char(f.min_price, 'FM$999,999,999,999') || ' and up'
             ELSE 'Price fits ' || to_char(f.min_price, 'FM$999,999,999,999')
                  || ' to ' || to_char(f.max_price, 'FM$999,999,999,999')
           END,
           CASE
             WHEN f.beds_fit IS NULL THEN 'Bedrooms not filled in'
             WHEN f.min_beds IS NOT NULL THEN trim_scale(f.bedrooms) || CASE WHEN f.bedrooms = 1 THEN ' bed' ELSE ' beds' END
           END,
           CASE
             WHEN f.baths_fit IS NULL THEN 'Bathrooms not filled in'
             WHEN f.min_baths IS NOT NULL THEN trim_scale(f.bathrooms) || CASE WHEN f.bathrooms = 1 THEN ' bath' ELSE ' baths' END
           END,
           CASE
             WHEN f.type_fits IS NULL THEN 'Property type not filled in'
             WHEN f.types IS NOT NULL THEN CASE f.type
               WHEN 'single_family' THEN 'Single family'
               WHEN 'condo' THEN 'Condo'
               WHEN 'townhouse' THEN 'Townhouse'
               WHEN 'multi_family' THEN 'Multi-family'
               WHEN 'land' THEN 'Land'
               ELSE 'Commercial'
             END
           END,
           CASE
             WHEN f.area_fits IS NULL THEN 'Zip code not filled in'
             WHEN f.areas IS NOT NULL THEN 'In ' || CASE WHEN f.by_zip THEN f.zip ELSE f.city END
           END
         ), ''), 'No search details yet, so any listing fits') AS reason
    FROM fitting f
   ORDER BY f.is_match DESC, f.client_name, f.address, f.deal_id, f.listing_id;
$function$;

REVOKE EXECUTE ON FUNCTION public.listing_buyer_matches(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.listing_buyer_matches(uuid, uuid) TO authenticated, service_role;

COMMENT ON FUNCTION public.listing_buyer_matches(uuid, uuid) IS
  'US-708: the caller''s open buyers a listing suits, or the listings that suit a buyer, with a one-line reason. is_match false means something could not be compared.';

-- One call for the whole Listings page. A row for every active listing, zeros
-- included, once the agent has an open buyer; nothing before that.
CREATE OR REPLACE FUNCTION public.listing_buyer_match_counts()
RETURNS TABLE (listing_id uuid, buyers integer, to_check integer)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, extensions, pg_temp
AS $function$
  SELECT l.id,
         (count(*) FILTER (WHERE m.is_match))::integer,
         (count(*) FILTER (WHERE NOT m.is_match))::integer
    FROM public.listings l
    LEFT JOIN public.listing_buyer_matches() m ON m.listing_id = l.id
   WHERE l.user_id = auth.uid()
     AND coalesce(l.status, 'active') = 'active'
     AND NOT l.is_sample
     AND EXISTS (
       SELECT 1 FROM public.deals d
        WHERE d.user_id = auth.uid() AND d.side = 'buy' AND d.status = 'open'
     )
   GROUP BY l.id;
$function$;

REVOKE EXECUTE ON FUNCTION public.listing_buyer_match_counts() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.listing_buyer_match_counts() TO authenticated, service_role;
