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

-- Rows still in uppercase are duplicates of a lowercase one. Move their connections there, or those
-- apps would lose the bunker. An app can have one connection per key, so if it has more, the one
-- already in place stays, else the newest moves. The duplicates themselves are kept: a migration
-- should not delete key material, and users can remove them on the Keys page.
UPDATE "bunker_connections" AS c
SET "nsec_key_id" = moved."kept_id"
FROM (
  SELECT DISTINCT ON (kept."id", dc."client_pubkey") dc."id", kept."id" AS "kept_id"
  FROM "bunker_connections" AS dc
  JOIN "nsec_keys" AS dup
    ON dup."id" = dc."nsec_key_id" AND dup."public_key" <> lower(dup."public_key")
  JOIN "nsec_keys" AS kept
    ON kept."user_id" = dup."user_id" AND kept."public_key" = lower(dup."public_key")
  WHERE NOT EXISTS (
    SELECT 1
    FROM "bunker_connections" AS existing
    WHERE existing."nsec_key_id" = kept."id" AND existing."client_pubkey" = dc."client_pubkey"
  )
  ORDER BY kept."id", dc."client_pubkey", dc."created_at" DESC, dc."id"
) AS moved
WHERE c."id" = moved."id";
