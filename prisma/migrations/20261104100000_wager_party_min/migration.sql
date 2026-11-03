-- With a zero minimum the live clamp (bet <= max(score, min)) holds every bet
-- at 0 from a zero score, so the official mode could never score. Mirrors
-- OFFICIAL_MODES in src/mode/mode-rules.ts for databases seeded before the
-- change; a fresh database gets the row from the seed. Safe to re-run.
UPDATE "Mode"
SET "rules" = jsonb_set("rules", '{wager,min}', '100'::jsonb),
    "updatedAt" = CURRENT_TIMESTAMP
WHERE "slug" = 'wager-party'
  AND "isOfficial" = true
  AND ("rules"->'wager'->>'min')::int = 0;

-- User-made modes with wager on and a zero minimum have the same problem and
-- would now also fail validation on their next edit; give them the official
-- floor (capped at their own maximum).
UPDATE "Mode"
SET "rules" = jsonb_set(
      "rules",
      '{wager,min}',
      to_jsonb(LEAST(100, COALESCE(("rules"->'wager'->>'max')::int, 1000)))
    ),
    "updatedAt" = CURRENT_TIMESTAMP
WHERE "isOfficial" = false
  AND ("rules"->'wager'->>'enabled')::boolean = true
  AND COALESCE(("rules"->'wager'->>'min')::int, 0) = 0;
