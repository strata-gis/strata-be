# Managed provider recovery

Provider in-flight budget failures are `503 / managed_provider_busy`, with `recoverable`, `retry_after`, `request_id`, `limit_source` and `reason` preserved on HTTP and SSE. A user balance failure remains `402 / insufficient_credits`. Provider funding/key limits are non-recoverable `managed_provider_funding_required` errors for operators; never suggest a Strata top-up for them.

PostgreSQL stores the cooldown per hashed provider credential. The database clock determines the remaining wait; concurrent failures can extend but never shorten it. An in-flight budget failure cools down for the provider's `Retry-After` (120 seconds when the header is absent) and stays recoverable. A provider funding or key-limit failure cools down for 15 minutes as `managed_provider_funding_required` with `recoverable: false`. Requests during either wait are rejected before credit reservations and before an upstream call. The five-minute balance check deletes only the funding cooldown when at least one reading exists and neither the account balance nor the key remainder is under its threshold ($10 and $5). A missing key limit is not treated as a low balance. The check never purchases credits. A low reading, or no reading at all, leaves the funding cooldown in place.

In-flight work also takes a PostgreSQL lease on the same credential digest, acquired before the credit hold and released on settle, release, or error. Every curated model shares one pool of eight slots. A full pool returns `managed_provider_busy` with `retry_after` 15 and writes no hold. Leases expire after three minutes so a dead instance cannot keep a slot. Tool-bearing requests reserve and send at most 8192 output tokens; a text-only request keeps the selected model's ceiling.

Already in-flight requests may finish. Only the selected model is sent upstream. Empty failed streams release their hold; partial streams settle once and report an error, never a successful tool execution.

Deploy the additive migrations in order. Rollback the application image if needed; leave the unused additive tables in place. No user ledger adjustment is part of recovery.

Run `node scripts/configure-provider-monitoring.mjs PROJECT REGION SERVICE GCLOUD_ACCOUNT` after deploying. It configures a five-minute read-only balance check and a Cloud Monitoring log alert. Existing notification channels are retained; a new policy opens incidents in the Cloud console until an operator attaches a destination. The script never prints credentials or purchases credits.

Validation on 2026-10-04: TypeScript checks and production build passed; 308 unit tests passed. The 186 integration tests passed on local PostgreSQL and again on a separate PostgreSQL 17 staging container with a separate Chroma instance. All 41 migrations applied on staging. Staging `/docs/json` exposed the compatible HTTP/SSE error fields. Fixtures are synthetic. Coverage includes cross-instance cooldown, no extra hold during the wait, expiry followed by success, one released and one settled hold, provider/user error separation, and requested-only tool telemetry.

Desktop acceptance additionally requires same-model retry with no tool replay, persistent manual resume after restart, deterministic GIS revalidation and a correctly georeferenced raster. Backend health alone does not prove those outcomes.

## Direct Claude fallback

Set `ANTHROPIC_API_KEY` in the backend secret environment and opt in with
`MANAGED_ANTHROPIC_FALLBACK_ENABLED=true`. The default caps are USD 2 per UTC day
and USD 60 per UTC month. The monthly cap tracks Strata gateway usage. Usage by
other applications against the same Claude account is governed by Claude Console
limits. Validate model access and data-handling requirements before enabling the
flag. Apply the additive budget migration before starting the candidate image.

OpenRouter retains priority. The same request can switch providers once after a
definitive primary rejection or a connection failure before send. A turn with
partial output, a cancellation, or an ambiguous transport failure keeps the
existing error path. The automatic model uses Haiku by default, with Sonnet for
eligible server-authorized complex runs. Explicit Lite and Standard selections
retain their model. Existing Strata credit eligibility and holds still apply.

`managed_anthropic_spend` records the USD-micros amount, UTC date, model, request
IDs, reason and settlement time. Missing settlement means the worst-case amount
is still booked for that period. Review these rows against provider evidence
before changing their booked amount. `managed_anthropic_completion` records
confirmed usage and cost without request content. Disable the flag and recreate
only the backend container to return to OpenRouter-only routing.
