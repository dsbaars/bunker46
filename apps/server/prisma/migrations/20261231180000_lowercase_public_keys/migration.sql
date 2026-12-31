-- Public keys used to be stored as the client sent them. The bunker compares them with keys derived
-- from the secret key, which are lowercase. A user's own duplicates are left alone: rewriting them
-- would break the unique index on (user_id, public_key).
UPDATE "nsec_keys" AS k
SET "public_key" = lower(k."public_key")
WHERE k."public_key" <> lower(k."public_key")
  AND NOT EXISTS (
    SELECT 1
    FROM "nsec_keys" AS other
    WHERE other."user_id" = k."user_id"
      AND other."id" <> k."id"
      AND lower(other."public_key") = lower(k."public_key")
  );
