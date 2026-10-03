# Managed provider recovery

Provider in-flight budget failures are `503 / managed_provider_busy`, with `recoverable`, `retry_after`, `request_id`, `limit_source` and `reason` preserved on HTTP and SSE. A user balance failure remains `402 / insufficient_credits`. Provider funding/key limits are non-recoverable `managed_provider_funding_required` errors for operators; never suggest a Strata top-up for them.

PostgreSQL stores the cooldown per hashed provider credential. The database clock determines the remaining wait; concurrent failures can extend but never shorten it. Requests during the wait are rejected before reservations. Already in-flight requests may finish. Only the selected model is sent upstream. Empty failed streams release their hold; partial streams settle once and report an error, never a successful tool execution.

Deploy both additive migrations in order. Rollback the application image if needed; leave the unused additive table in place. No user ledger adjustment is part of recovery.

Run `node scripts/configure-provider-monitoring.mjs PROJECT REGION SERVICE GCLOUD_ACCOUNT` after deploying. It configures a five-minute read-only balance check and a Cloud Monitoring log alert. Existing notification channels are retained; a new policy opens incidents in the Cloud console until an operator attaches a destination. The script never prints credentials or purchases credits.

Validation on 2026-10-04: TypeScript checks and production build passed; 308 unit tests passed. The 186 integration tests passed on local PostgreSQL and again on a separate PostgreSQL 17 staging container with a separate Chroma instance. All 41 migrations applied on staging. Staging `/docs/json` exposed the compatible HTTP/SSE error fields. Fixtures are synthetic. Coverage includes cross-instance cooldown, no extra hold during the wait, expiry followed by success, one released and one settled hold, provider/user error separation, and requested-only tool telemetry.

Desktop acceptance additionally requires same-model retry with no tool replay, persistent manual resume after restart, deterministic GIS revalidation and a correctly georeferenced raster. Backend health alone does not prove those outcomes.
