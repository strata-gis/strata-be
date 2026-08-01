# Chroma on Cloud Run

`strata-chroma` runs Chroma `1.5.3` as a sidecar behind the Nginx proxy defined in
this directory. The sidecar has no ingress port. The proxy requires the
`x-chroma-token` stored in Secret Manager as `strata-chroma-token`; `strata-be`
receives the same secret as `CHROMA_AUTH_TOKEN`.

Deploy the proxy image, then apply `service.cloudrun.yaml` in `europe-west1`.
Keep both minimum and maximum scale at one: Chroma is a single-node store.

## Activation sequence

1. Deploy the database migration through the approved `DB Deploy` workflow.
2. Deploy `strata-be` with `CHROMA_URL`, `CHROMA_AUTH_TOKEN` from Secret Manager,
   and `INDEX_VECTOR_STORE=chroma`.
3. Run `src/backfill-index.ts --dry-run`, then the idempotent backfill.
4. Verify `/health/ready` and a collection upsert/query/delete probe.

## Persistence constraint

The current Cloud Run service has no durable volume. Its data survives only while
the single instance remains alive; a replacement or new revision loses the local
Chroma index. Do not route production knowledge-base traffic to Chroma until a
durable, database-safe storage design is deployed and tested. Postgres remains
the active production vector-store rollback until then.
