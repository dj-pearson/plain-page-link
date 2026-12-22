-- US-161: a new agent's page starts with the Street Sign theme.
--
-- Only the column's default changes. Every row already here keeps the theme it
-- has, 'default' included, which is how an agent who was here before keeps the
-- page they had. The onboarding wizard stores the choice by name as well, so a
-- database without this migration only affects someone who never opens it: they
-- get 'default', the page everyone had before.

ALTER TABLE public.profiles ALTER COLUMN theme SET DEFAULT 'street-sign';

COMMENT ON COLUMN public.profiles.theme IS
  'A theme id from DEFAULT_THEMES (src/lib/themes.ts) or a saved theme as JSON. ''street-sign'' is AgentBio''s own look (US-161); ''default'', unknown ids and NULL are drawn as they were before it. Never rewrite existing rows.';
