-- Public keys used to be stored as the client sent them. The bunker compares them with keys derived
-- from the secret key, which are lowercase, and only listens for a key when they are equal.

-- One row per user and key becomes lowercase: the one that already is, else the oldest.
UPDATE "nsec_keys"
SET "public_key" = lower("public_key")
WHERE "public_key" <> lower("public_key")
  AND "id" IN (
    SELECT DISTINCT ON ("user_id", lower("public_key")) "id"
    FROM "nsec_keys"
    ORDER BY "user_id", lower("public_key"), ("public_key" = lower("public_key")) DESC,
      "created_at", "id"
  );

-- Rows still in uppercase are duplicates of a lowercase one, and the bunker no longer listens for
-- them. Move their connections to the lowercase row, or those apps would lose the bunker. An app can
-- have one connection per key, so if it has more, the first of these goes there: active, pending,
-- already there, newest. One that has to make way takes the place of the one that replaces it.
-- The duplicates themselves are kept: a migration should not delete key material, and users can
-- remove them on the Keys page.
DO $$
DECLARE
  best RECORD;
BEGIN
  FOR best IN
    SELECT *
    FROM (
      SELECT DISTINCT ON (kept."id", c."client_pubkey")
        c."id",
        c."client_pubkey",
        c."nsec_key_id" AS "from_id",
        kept."id" AS "kept_id",
        in_place."id" AS "in_place_id"
      FROM "bunker_connections" AS c
      JOIN "nsec_keys" AS k ON k."id" = c."nsec_key_id"
      JOIN "nsec_keys" AS kept
        ON kept."user_id" = k."user_id" AND kept."public_key" = lower(k."public_key")
      LEFT JOIN "bunker_connections" AS in_place
        ON in_place."nsec_key_id" = kept."id" AND in_place."client_pubkey" = c."client_pubkey"
      ORDER BY kept."id", c."client_pubkey", c."status" = 'ACTIVE' DESC,
        c."status" = 'PENDING' DESC, k."id" = kept."id" DESC, c."created_at" DESC, c."id"
    ) AS ranked
    WHERE ranked."from_id" <> ranked."kept_id"
  LOOP
    -- The unique index on (client_pubkey, nsec_key_id) does not allow swapping them directly. The
    -- stand-in is random, because any fixed value, also an empty one, may be in use already.
    UPDATE "bunker_connections" SET "client_pubkey" = gen_random_uuid()::text
    WHERE "id" = best."in_place_id";
    UPDATE "bunker_connections" SET "nsec_key_id" = best."kept_id" WHERE "id" = best."id";
    UPDATE "bunker_connections"
    SET "client_pubkey" = best."client_pubkey", "nsec_key_id" = best."from_id"
    WHERE "id" = best."in_place_id";
  END LOOP;
END $$;
