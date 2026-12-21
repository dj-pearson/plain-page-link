-- US-700: import past clients from a spreadsheet.
--
-- import_contacts() writes one batch of an import: at most 100 people the
-- import-contacts edge function has already checked and encrypted. It decides,
-- per row and in file order, whether the person is added, and adds them with
-- their key dates.
--
-- One function rather than plain inserts because three things have to be true
-- together, and only a transaction holding a lock can make them so:
--
--   * nobody is added twice. A row whose email or phone fingerprint matches one
--     of the agent's clients is skipped, as is a person earlier in the same
--     file. A row with neither is compared by name (and address, when both have
--     one), or importing the same file again would add it again.
--   * the plan's client limit holds. The contacts trigger only meters a signed-in
--     owner, and the service role is not one, so the limit is applied here, from
--     the same plan_limit / plan_usage it uses.
--   * two imports running at once see each other's rows: a per-agent advisory
--     lock, held to the end of the transaction.
--
-- The batch is all or nothing apart from a row a CHECK refuses, which is
-- reported as 'failed' without losing the rest. The caller derives each id from
-- the import and the row, so a batch sent again after a lost answer finds its
-- own rows and reports them as added.
--
-- If any of the agent's clients has contact details but no fingerprint yet,
-- nothing is written and {"ready": false} is returned: the edge function
-- fingerprints them and asks again.
--
-- A client holding a copy of a locked lead's details (US-254) is not counted as
-- a match. Reporting it would let an agent confirm a locked lead's email or
-- phone by importing guesses.
--
-- Service role only.

CREATE OR REPLACE FUNCTION public.import_contacts(_user_id uuid, _rows jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public, extensions, pg_temp
AS $function$
DECLARE
  v_row jsonb;
  v_id uuid;
  v_email_hash text;
  v_phone_hash text;
  v_name text;
  v_address text;
  v_exists boolean;
  v_limit integer;
  v_used integer;
  v_status text;
  v_results jsonb := '[]'::jsonb;
BEGIN
  IF _user_id IS NULL OR jsonb_typeof(_rows) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'import_contacts needs a user and a list of rows' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF jsonb_array_length(_rows) > 100 THEN
    RAISE EXCEPTION 'import_contacts takes at most 100 rows' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('import_contacts:' || _user_id::text, 0));

  IF EXISTS (
    SELECT 1 FROM public.contacts
     WHERE user_id = _user_id
       AND lookup_hashed_at IS NULL
       AND (encrypted_email IS NOT NULL OR encrypted_phone IS NOT NULL)
  ) THEN
    RETURN jsonb_build_object('ready', false);
  END IF;

  v_limit := public.plan_limit(_user_id, 'contacts');
  v_used := public.plan_usage(_user_id, 'contacts');

  FOR v_row IN
    SELECT t.value FROM jsonb_array_elements(_rows) WITH ORDINALITY AS t(value, n) ORDER BY t.n
  LOOP
    v_id := (v_row ->> 'id')::uuid;
    v_email_hash := v_row ->> 'email_hash';
    v_phone_hash := v_row ->> 'phone_hash';

    IF EXISTS (SELECT 1 FROM public.contacts WHERE id = v_id AND user_id = _user_id) THEN
      v_status := 'added';
    ELSE
      IF v_email_hash IS NOT NULL OR v_phone_hash IS NOT NULL THEN
        SELECT EXISTS (
          SELECT 1 FROM public.contacts c
           WHERE c.user_id = _user_id
             AND (c.email_hash = v_email_hash OR c.phone_hash = v_phone_hash)
             AND NOT EXISTS (
               SELECT 1 FROM public.locked_lead_ciphertexts(
                 _user_id, ARRAY[c.encrypted_email, c.encrypted_phone]))
        ) INTO v_exists;
      ELSE
        v_name := lower(btrim(concat_ws(' ', v_row ->> 'first_name', v_row ->> 'last_name')));
        v_address := lower(btrim(coalesce(v_row ->> 'address', '')));
        SELECT EXISTS (
          SELECT 1 FROM public.contacts c
           WHERE c.user_id = _user_id
             AND lower(btrim(concat_ws(' ', c.first_name, c.last_name))) = v_name
             AND (v_address = ''
                  OR btrim(coalesce(c.address, '')) = ''
                  OR lower(btrim(c.address)) = v_address)
        ) INTO v_exists;
      END IF;

      IF v_exists THEN
        v_status := 'duplicate';
      ELSIF v_limit <> -1 AND v_used >= v_limit THEN
        v_status := 'over_limit';
      ELSE
        BEGIN
          INSERT INTO public.contacts (
            id, user_id, first_name, last_name, encrypted_email, encrypted_phone,
            email_hash, phone_hash, lookup_hashed_at, relationship, address, city, state,
            zip_code, notes, tags, source
          ) VALUES (
            v_id, _user_id, v_row ->> 'first_name', v_row ->> 'last_name',
            v_row ->> 'encrypted_email', v_row ->> 'encrypted_phone',
            v_email_hash, v_phone_hash, now(), v_row ->> 'relationship',
            v_row ->> 'address', v_row ->> 'city', v_row ->> 'state',
            v_row ->> 'zip_code', v_row ->> 'notes',
            ARRAY(SELECT jsonb_array_elements_text(coalesce(v_row -> 'tags', '[]'::jsonb))),
            'Spreadsheet import'
          );
          INSERT INTO public.contact_key_dates (
            user_id, contact_id, kind, label, event_date, year_known, recurs_annually
          )
          SELECT _user_id, v_id, d.kind, d.label, d.event_date, d.year_known, d.recurs_annually
            FROM jsonb_to_recordset(coalesce(v_row -> 'key_dates', '[]'::jsonb))
              AS d(kind text, label text, event_date date, year_known boolean, recurs_annually boolean);
          v_used := v_used + 1;
          v_status := 'added';
        EXCEPTION
          -- One bad row must not lose the other 99. Anything else aborts the batch.
          WHEN check_violation OR not_null_violation OR unique_violation
            OR datetime_field_overflow OR invalid_datetime_format THEN
            v_status := 'failed';
        END;
      END IF;
    END IF;

    v_results := v_results || jsonb_build_object('row', (v_row ->> 'row')::integer, 'status', v_status);
  END LOOP;

  RETURN jsonb_build_object('ready', true, 'results', v_results);
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.import_contacts(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.import_contacts(uuid, jsonb) TO service_role;

COMMENT ON FUNCTION public.import_contacts(uuid, jsonb) IS
  'US-700: adds one batch of an agent''s spreadsheet import, skipping people they already have and stopping at the plan''s client limit. Called by the import-contacts edge function; service role only.';
