# Managed credit reservation correction

Scope: core. Change: code. Reuse: candidate. Roadmap: B2.

A positive balance could be rejected because the gateway reserved the most expensive
fallback and the maximum possible output, even for a cheaper selected model. The
error incorrectly described this as exhausted credits.

The gateway now reserves the selected model's estimate, excludes costlier fallbacks,
and reduces the output ceiling to fit spendable credits while preserving the selected
model. The minimum useful response budget is 1,024 tokens, or a smaller explicitly
requested limit. Requests that cannot cover this minimum still return HTTP 402 before
provider dispatch. The atomic reservation remains authoritative under concurrency;
only actual usage is charged, and unused reservations are released.

HTTP 402 retains `insufficient_credits` and `purchaseUrl`, adds `availableCredits`
and `requiredCredits`, and includes both values in the message for older desktops.
Existing desktop 1.6.0 receives the backend correction without an application update;
its hardcoded introductory credit warning still requires the desktop UI update.
No account-specific behavior, plan change, migration or automatic tool replay.

Local validation (Node 22): both TypeScript checks, 300 unit tests, all 184
integration tests across 31 files using isolated PostgreSQL and Chroma, and the
production build passed. New coverage verifies streaming/non-streaming balance
budgeting, selected-model preservation, expensive-fallback exclusion, and accurate
HTTP 402 responses without provider calls, charges or leaked holds. Existing
concurrency and settlement accounting regression tests passed.

The first local integration attempt lacked the Chroma port configuration; it was
corrected and the full suite passed. GitHub Actions are replaced by these local
gates at the owner's request due to exhausted hosted quota.

Deployment: prepare a no-traffic candidate from the same immutable image, validate
readiness and authenticated compatibility, then promote. Rollback revision:
`strata-be-fix161`. No production database migration or seed is needed.
