-- A permission without a kind (nip44_encrypt, or sign_event for every kind) could be stored more
-- than once: the unique index on (connection_id, method, kind) treats two NULL kinds as different.
-- Clients that ask for their permissions on every connect left a new pending request each time, and
-- approving it stored the grant again. Keep one row per connection, method and kind: a grant if
-- there is one, else a single request.
--
-- Prisma does not run a migration file as one transaction. A DO block is one statement, so the steps
-- below succeed or fail together, and the lock keeps a late insert from adding a duplicate between the
-- DELETE and CREATE UNIQUE INDEX. A failed run leaves the old index, so the migration can be repeated.
-- No BEGIN/COMMIT here: the integration tests run this file inside their own transaction.
DO $$
BEGIN
  LOCK TABLE "connection_permissions" IN ACCESS EXCLUSIVE MODE;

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

  -- From now on the index refuses a second row without a kind too, also when two requests arrive at
  -- the same time. schema.prisma cannot express NULLS NOT DISTINCT; see the comment at its @@unique.
  DROP INDEX "connection_permissions_connection_id_method_kind_key";
  CREATE UNIQUE INDEX "connection_permissions_connection_id_method_kind_key"
    ON "connection_permissions" ("connection_id", "method", "kind") NULLS NOT DISTINCT;
END $$;
