-- A permission without a kind (nip44_encrypt, or sign_event for every kind) could be stored more
-- than once: the unique index on (connection_id, method, kind) treats two NULL kinds as different.
-- Clients that ask for their permissions on every connect left a new pending request each time, and
-- approving it stored the grant again. Keep one row per connection, method and kind: a grant if
-- there is one, else a single request.
DELETE FROM "connection_permissions" AS p
USING (
  SELECT "id",
    row_number() OVER (
      PARTITION BY "connection_id", "method", "kind"
      ORDER BY "allowed" DESC, "id"
    ) AS n
  FROM "connection_permissions"
) AS ranked
WHERE p."id" = ranked."id" AND ranked.n > 1;
