-- US-736: lead routing read a budget by deleting everything but its digits, so
-- '500k-750k' was 500750, '0-250k' was 250 and '2m+' was 2. A price rule then
-- sent the lead to the wrong teammate. Text with two dots in it ('1.2.3') did
-- not cast at all, and the lead skipped every rule and the round robin too.
--
-- parse_price_range() reads the ranges the buyer form offers ('0-250k',
-- '500k-750k', '2m+'), their labels ('Under $250k') and the usual typed forms.
-- auto_assign_lead() matches a price rule only when the whole budget lies
-- inside the rule's limits, so a budget that straddles a limit, or that nobody
-- can read, goes on to the next rule and then the round robin.

-- {lowest, highest}; highest is NULL when there is no ceiling. NULL when the
-- text is not a price or a range of them. The amounts are parse_listing_price's
-- (US-708), which refuses anything under 1,000: '450' may mean 450,000.
CREATE OR REPLACE FUNCTION public.parse_price_range(_range text)
RETURNS numeric[]
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, extensions, pg_temp
AS $function$
DECLARE
  v_text text := btrim(regexp_replace(lower(_range), '[\s\u00a0]+', ' ', 'g'));
  v_ceiling text := coalesce(
    substring(v_text FROM '^(?:under|below|less than|up to|max|maximum) (.+)$'),
    -- '0-250k' and '$0 - $250,000'
    substring(v_text FROM '^\$?0k? ?(?:-|–|—|to) ?(.+)$')
  );
  v_floor text := coalesce(
    substring(v_text FROM '^(?:over|above|more than|at least|from|min|minimum) (.+)$'),
    substring(v_text FROM '^(.+?) ?(?:\+|and up|and over|and above|or more)$')
  );
  v_found numeric[] := public.parse_listing_price(coalesce(v_ceiling, v_floor, v_text));
BEGIN
  IF v_ceiling IS NULL AND v_floor IS NULL THEN
    RETURN v_found;
  END IF;
  -- 'under 400k-500k' does not name one limit.
  IF v_found IS NULL OR v_found[1] <> v_found[2] THEN
    RETURN NULL;
  END IF;
  RETURN CASE WHEN v_ceiling IS NOT NULL THEN ARRAY[0, v_found[1]] ELSE ARRAY[v_found[1], NULL] END;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.parse_price_range(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.parse_price_range(text) TO service_role;

-- Identical to 20261108000454 except for how the price is read and compared.
CREATE OR REPLACE FUNCTION public.auto_assign_lead()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $function$
DECLARE
  v_team_id UUID;
  v_owner_id UUID;
  v_rule RECORD;
  v_price NUMERIC[];
  v_members UUID[];
  v_idx INTEGER;
BEGIN
  IF NEW.assigned_to IS NOT NULL THEN
    RETURN NEW;
  END IF;

  SELECT id, owner_id INTO v_team_id, v_owner_id
  FROM public.teams WHERE owner_id = NEW.user_id LIMIT 1;
  IF v_team_id IS NULL THEN
    RETURN NEW; -- solo agent, no routing
  END IF;

  v_price := public.parse_price_range(NEW.price_range);

  FOR v_rule IN
    SELECT * FROM public.lead_routing_rules
    WHERE team_id = v_team_id AND is_active = true
    ORDER BY priority ASC, created_at ASC
  LOOP
    IF (v_rule.criteria->>'lead_type' IS NULL OR v_rule.criteria->>'lead_type' = NEW.lead_type)
       AND (v_rule.criteria->>'source' IS NULL OR v_rule.criteria->>'source' = NEW.source)
       AND (
         v_rule.criteria->>'zip' IS NULL
         OR (
           NEW.property_address IS NOT NULL
           -- \m and \M are Postgres word boundaries. Anchoring both ends stops
           -- '8460' matching '84604' and '84604' matching '846041'.
           AND NEW.property_address ~ ('\m' || regexp_replace(v_rule.criteria->>'zip', '[^0-9]', '', 'g') || '\M')
         )
       )
       -- US-736: the whole budget inside the limits. An unreadable budget, one
       -- with no ceiling against price_max, or a limit that is not a number
       -- compares as NULL, which is no match.
       AND (
         v_rule.criteria->>'price_min' IS NULL
         OR v_price[1] >= substring(v_rule.criteria->>'price_min' FROM '^\s*(\d{1,12}(?:\.\d+)?)\s*$')::NUMERIC
       )
       AND (
         v_rule.criteria->>'price_max' IS NULL
         OR v_price[2] <= substring(v_rule.criteria->>'price_max' FROM '^\s*(\d{1,12}(?:\.\d+)?)\s*$')::NUMERIC
       )
    THEN
      -- US-454: the assignee must still be on the team. Assigning a lead
      -- grants read and update on it, so a stale rule would hand the team's
      -- leads to someone it removed.
      IF v_rule.assigned_to IS NOT NULL
         AND (
           v_rule.assigned_to = v_owner_id
           OR EXISTS (
             SELECT 1 FROM public.team_members m
             WHERE m.team_id = v_team_id
               AND m.user_id = v_rule.assigned_to
               AND m.accepted_at IS NOT NULL
           )
         )
      THEN
        NEW.assigned_to := v_rule.assigned_to;
        PERFORM log_audit_event(NEW.user_id, 'lead_auto_assign', 'success', 'lead', NEW.id::text,
          NULL, NULL, jsonb_build_object('rule_id', v_rule.id, 'rule_name', v_rule.name), 'low', NULL);
        RETURN NEW;
      END IF;
    END IF;
  END LOOP;

  SELECT array_agg(user_id ORDER BY invited_at) INTO v_members
  FROM public.team_members
  WHERE team_id = v_team_id AND accepted_at IS NOT NULL AND user_id IS NOT NULL;

  IF v_members IS NOT NULL AND array_length(v_members, 1) > 0 THEN
    INSERT INTO public.team_round_robin (team_id, last_index)
    VALUES (v_team_id, 0)
    ON CONFLICT (team_id) DO UPDATE
      SET last_index = (public.team_round_robin.last_index + 1) % array_length(v_members, 1)
    RETURNING last_index INTO v_idx;

    NEW.assigned_to := v_members[v_idx + 1]; -- arrays are 1-indexed
    PERFORM log_audit_event(NEW.user_id, 'lead_auto_assign', 'success', 'lead', NEW.id::text,
      NULL, NULL, jsonb_build_object('method', 'round_robin'), 'low', NULL);
  END IF;

  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'auto_assign_lead failed: %', SQLERRM;
  RETURN NEW;
END;
$function$;
