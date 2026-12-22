-- One JSON object per line describing the public schema (US-695).
-- Reads the catalogs only: no table's rows, no sequence's value. Everything an
-- extension owns is left out. Run with search_path = pg_catalog, so every
-- expression comes back schema-qualified and nothing in the inspected database
-- can shadow a function used here.
WITH ext AS (
  SELECT classid, objid FROM pg_depend WHERE deptype = 'e'
),
rel AS (
  SELECT c.* FROM pg_class c
  WHERE c.relnamespace = 'public'::regnamespace
    AND NOT EXISTS (SELECT 1 FROM ext WHERE classid = 'pg_class'::regclass AND objid = c.oid)
),
tab AS (SELECT * FROM rel WHERE relkind IN ('r', 'p')),
fn AS (
  SELECT p.*, p.proname || '(' || oidvectortypes(p.proargtypes) || ')' AS sig
  FROM pg_proc p
  WHERE p.pronamespace = 'public'::regnamespace AND p.prokind IN ('f', 'p')
    AND NOT EXISTS (SELECT 1 FROM ext WHERE classid = 'pg_proc'::regclass AND objid = p.oid)
),
roles AS (SELECT oid, rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role')),
items(kind, name, parent, def) AS (
  SELECT 'table', relname::text, NULL::text, '{}'::jsonb FROM tab
  UNION ALL
  SELECT 'rls', relname, relname, jsonb_build_object('enabled', relrowsecurity) FROM tab
  UNION ALL
  SELECT 'view', relname, NULL,
         jsonb_build_object('query', pg_get_viewdef(oid), 'options', coalesce(to_jsonb(reloptions), '[]'))
  FROM rel WHERE relkind IN ('v', 'm')
  UNION ALL
  SELECT 'column', t.relname || '.' || a.attname, t.relname,
         jsonb_build_object(
           'type', format_type(a.atttypid, a.atttypmod),
           'required', a.attnotnull,
           'default', pg_get_expr(d.adbin, d.adrelid),
           'generated', a.attgenerated <> '',
           'identity', a.attidentity <> '')
  FROM tab t
  JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum > 0 AND NOT a.attisdropped
  LEFT JOIN pg_attrdef d ON d.adrelid = t.oid AND d.adnum = a.attnum
  UNION ALL
  SELECT 'enum', ty.typname, NULL,
         jsonb_build_object('values', (SELECT jsonb_agg(e.enumlabel ORDER BY e.enumsortorder) FROM pg_enum e WHERE e.enumtypid = ty.oid))
  FROM pg_type ty
  WHERE ty.typnamespace = 'public'::regnamespace AND ty.typtype = 'e'
    AND NOT EXISTS (SELECT 1 FROM ext WHERE classid = 'pg_type'::regclass AND objid = ty.oid)
  UNION ALL
  -- The body is compared by hash and never printed: a hand-written trigger can
  -- hold a webhook address or a key. Line endings and trailing blanks are not
  -- differences (a function pasted from Windows has both).
  SELECT 'function', sig, NULL,
         jsonb_build_object(
           'arguments', pg_get_function_arguments(oid),
           'returns', pg_get_function_result(oid),
           'language', (SELECT lanname FROM pg_language l WHERE l.oid = prolang),
           'security_definer', prosecdef,
           'volatility', provolatile,
           'strict', proisstrict,
           'settings', coalesce(to_jsonb(proconfig), '[]'),
           'body', md5(btrim(regexp_replace(coalesce(pg_get_function_sqlbody(oid), prosrc), '[ \t\r]*(\n|$)', '\1', 'g'), E' \t\n')))
  FROM fn
  UNION ALL
  SELECT 'policy', t.relname || ': ' || p.polname, t.relname,
         jsonb_build_object(
           'command', CASE p.polcmd WHEN 'r' THEN 'SELECT' WHEN 'a' THEN 'INSERT' WHEN 'w' THEN 'UPDATE' WHEN 'd' THEN 'DELETE' ELSE 'ALL' END,
           'permissive', p.polpermissive,
           'roles', (SELECT jsonb_agg(CASE WHEN r = 0 THEN 'public' ELSE pg_get_userbyid(r)::text END ORDER BY CASE WHEN r = 0 THEN 'public' ELSE pg_get_userbyid(r)::text END)
                     FROM unnest(p.polroles) r),
           'using', pg_get_expr(p.polqual, p.polrelid),
           'check', pg_get_expr(p.polwithcheck, p.polrelid))
  FROM pg_policy p JOIN tab t ON t.oid = p.polrelid
  UNION ALL
  SELECT 'trigger', t.relname || ': ' || g.tgname, t.relname,
         jsonb_build_object('definition', pg_get_triggerdef(g.oid), 'enabled', g.tgenabled <> 'D')
  FROM pg_trigger g JOIN tab t ON t.oid = g.tgrelid WHERE NOT g.tgisinternal
  UNION ALL
  SELECT 'index', i.relname, t.relname, jsonb_build_object('definition', pg_get_indexdef(i.oid))
  FROM pg_index x JOIN rel i ON i.oid = x.indexrelid JOIN tab t ON t.oid = x.indrelid
  WHERE NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid = i.oid AND k.contype IN ('p', 'u', 'x'))
  UNION ALL
  SELECT 'constraint', t.relname || ': ' || k.conname, t.relname,
         jsonb_build_object('definition', pg_get_constraintdef(k.oid))
  FROM pg_constraint k JOIN tab t ON t.oid = k.conrelid
  WHERE k.contype IN ('p', 'u', 'f', 'c', 'x')
  UNION ALL
  -- What each API role can really do, PUBLIC included. `columns` lists rights
  -- held on some columns only.
  SELECT 'grant', 'table ' || t.relname || ' to ' || r.rolname, t.relname,
         jsonb_build_object(
           'can', (SELECT coalesce(jsonb_agg(p ORDER BY p), '[]') FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p
                   WHERE has_table_privilege(r.oid, t.oid, p)),
           'columns', (SELECT coalesce(jsonb_object_agg(p, cols), '{}') FROM (
                         SELECT p, jsonb_agg(a.attname ORDER BY a.attname) AS cols
                         FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE']) p
                         JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum > 0 AND NOT a.attisdropped AND a.attacl IS NOT NULL
                         WHERE NOT has_table_privilege(r.oid, t.oid, p) AND has_column_privilege(r.oid, t.oid, a.attnum, p)
                         GROUP BY p) x))
  FROM rel t CROSS JOIN roles r WHERE t.relkind IN ('r', 'p', 'v', 'm')
  UNION ALL
  SELECT 'grant', 'function ' || fn.sig || ' to ' || r.rolname, fn.sig,
         jsonb_build_object('can', CASE WHEN has_function_privilege(r.oid, fn.oid, 'EXECUTE') THEN '["EXECUTE"]'::jsonb ELSE '[]'::jsonb END, 'columns', '{}'::jsonb)
  FROM fn CROSS JOIN roles r
)
SELECT jsonb_build_object('kind', kind, 'name', name, 'parent', parent, 'def', def) FROM items ORDER BY kind, name;
