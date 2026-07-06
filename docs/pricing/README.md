# Strata pricing catalog (internal)

Documentazione interna per abbonamenti, conversione token→crediti e margini sui modelli upstream.
**Non è usata a runtime** — la source of truth operativa resta [`prisma/seed.ts`](../../prisma/seed.ts) finché non viene aggiornata manualmente dopo ogni revisione qui.

## File

| File | Contenuto |
|------|-----------|
| [`strata-pricing-catalog.csv`](./strata-pricing-catalog.csv) | Catalogo unificato (meta, piani, modelli, tool, scenari) |

## Come leggere il CSV

Filtra per colonna `record_type`:

| `record_type` | Righe |
|---------------|-------|
| `meta` | Costanti economiche (valuta, margine target, profilo turno tipico) |
| `plan` | Tier abbonamento (FREE / PRO / ULTRA / ENTERPRISE) |
| `model` | Prezzo crediti per 1k token + costo upstream provider |
| `tool` | Tariffa flat per chiamata tool |
| `scenario` | Simulazioni margine lordo per tier Pro / Ultra |

## Formule

### Costo upstream (USD)

```
upstream_cost_usd = (input_tokens / 1000) * (upstream_usd_per_1m_input / 1000)
                  + (output_tokens / 1000) * (upstream_usd_per_1m_output / 1000)
```

### Crediti addebitati (runtime)

Implementato in `src/modules/credits/credits.service.ts` → `quoteCredits`:

```
credits_charged = ceil((input_tokens / 1000) * credits_per_1k_input
                  + (output_tokens / 1000) * credits_per_1k_output)
```

### Derivazione crediti/1k (documentazione)

```
raw_credits_per_1k = (upstream_usd_per_1m / 1000) * markup_multiplier / credit_reference_usd
credits_per_1k     = arrotondamento umano (1, 2, 4, 5, 18, …)
```

Dove `markup_multiplier = 1 / (1 - target_gross_margin_pct)` (es. 2.38 per margine ~58%).

### Margine lordo su COGS AI (per scenario)

```
gross_margin_pct = (subscription_usd - estimated_cogs_usd) / subscription_usd * 100
```

Gli scenari assumono un turno agente GIS tipico (8k input + 1.5k output token) salvo diversa indicazione in `notes`.

## Checklist sync → seed → Stripe

Dopo ogni revisione approvata del CSV:

1. [ ] Aggiornare `PLANS` in [`prisma/seed.ts`](../../prisma/seed.ts) (`priceCents`, `monthlyCredits`, `rateLimitPerMin`, `allowedModels`)
2. [ ] Aggiornare `MODEL_PRICES` in [`prisma/seed.ts`](../../prisma/seed.ts)
3. [ ] Aggiornare flat-rate tool in `search.service.ts` / `fetch.service.ts` se cambiati
4. [ ] Eseguire `npm run db:seed` su ambiente target
5. [ ] Creare o aggiornare Stripe Price objects per PRO / ULTRA e impostare `stripePriceId` sui piani in DB
6. [ ] Verificare test integrazione billing/credits
7. [ ] Aggiornare `pricing_review_date` nel CSV

## Manutenzione

- Rivedere i costi upstream **trimestralmente** (listini OpenAI, Anthropic, OpenRouter cambiano).
- Il margine sostenibile assume **utilizzo medio 15–25%** del grant mensile; al 100% su modelli top-tier il COGS può superare il ricavo — mitigare con rate limit, upgrade tier o overage.

## Owner

Team prodotto / finance — proposta revisione via MR su `strata-be`.
