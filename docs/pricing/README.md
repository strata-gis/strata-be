# Strata pricing catalog (internal)

Documentazione interna per abbonamenti, conversione token→crediti e margini sui modelli upstream.

**Il CSV in questa cartella resta puramente documentale** — non è letto a runtime. La source of
truth operativa è il database (`Plan`, `ModelPrice`, `ToolPrice`, `PricingConfig`), popolato da
[`prisma/seed.ts`](../../prisma/seed.ts) e mantenuto aggiornato dal convertitore prezzi in background
(`src/modules/pricing/`, task Cloud `pricing-sync`) che sincronizza i costi upstream OpenRouter nei
prezzi crediti dei modelli `kind: 'openrouter'` dell'allowlist curata
([`curated-models.ts`](../../src/modules/pricing/curated-models.ts)). Il CSV va aggiornato dopo ogni
revisione di piani/tool/costanti per restare uno snapshot leggibile della stessa configurazione.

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

### Derivazione crediti/1k (background pricing-sync)

Implementato in [`src/modules/pricing/pricing-converter.ts`](../../src/modules/pricing/pricing-converter.ts)
e orchestrato da [`pricing-sync.service.ts`](../../src/modules/pricing/pricing-sync.service.ts) (task
Cloud `pricing-sync`, eseguito su schedule esterno via Cloud Scheduler):

```
raw_credits_per_1k = (upstream_usd_per_1m / 1000) * markup_multiplier / credit_reference_usd
credits_per_1k     = round(raw_credits_per_1k), minimo 1
```

Dove `markup_multiplier = 1 / (1 - target_gross_margin_pct)` (**1.5 per margine ~33%** nel modello a
pacchetti prepagati) e `credit_reference_usd` (**$0.00109 ≈ €0.001/credito**) è il valore di vendita
di un credito: i pacchetti vendono 1000 crediti = €1, così il margine regge anche a consumo pieno
(`anthropic/claude-sonnet-4.6` $3/$15 per 1M → 4/21 crediti per 1k). Le costanti vivono in
`PricingConfig` (fallback ai default in codice se la tabella è vuota). Spec completa del modello
prepagato: `Strata-docs/pricing-crediti-pacchetti.md`.

Solo i modelli con `kind: 'openrouter'` nella allowlist curata vengono sincronizzati automaticamente.
Gli entry infrastrutturali `managed-plan` e `openrouter/auto` non sono mai fatturati direttamente:
il gateway risolve il primo per tier e fattura il modello effettivamente servito. `strata-embedding-384`
mantiene invece il valore manuale del seed/catalogo.

### Margine lordo su COGS AI (per scenario)

```
gross_margin_pct = (subscription_usd - estimated_cogs_usd) / subscription_usd * 100
```

Gli scenari assumono un turno agente GIS tipico (8k input + 1.5k output token) salvo diversa indicazione in `notes`; sono illustrativi, non derivati da telemetria reale.

## Checklist sync → seed → Stripe

Dopo ogni revisione approvata del CSV (piani, tool, costanti — i prezzi dei modelli OpenRouter sono automatici):

1. [ ] Aggiornare `PLANS` in [`prisma/seed.ts`](../../prisma/seed.ts) (`priceCents`, `monthlyCredits`, `rateLimitPerMin`)
2. [ ] Aggiornare l'allowlist curata in [`curated-models.ts`](../../src/modules/pricing/curated-models.ts) se cambia il set di modelli o i tier minimi
3. [ ] Aggiornare `TOOL_PRICES` in [`prisma/seed.ts`](../../prisma/seed.ts) se cambiano le tariffe flat dei tool
4. [ ] Aggiornare `PRICING_CONFIG` in [`prisma/seed.ts`](../../prisma/seed.ts) se cambiano `markup_multiplier` / `credit_reference_usd`
5. [ ] Eseguire `npm run db:seed` sull'ambiente target
6. [ ] Eseguire manualmente il task `pricing-sync` (o attendere il prossimo run schedulato) per popolare/aggiornare i prezzi reali dei modelli OpenRouter
7. [ ] Creare o aggiornare Stripe Price objects per PRO (€20) / ULTRA (€50) e impostare `stripePriceId` sui piani in DB
8. [ ] Verificare i test di integrazione billing/credits/pricing-sync
9. [ ] Aggiornare `pricing_review_date` nel CSV

## Manutenzione

- Il task `pricing-sync` gira su uno schedule esterno (Cloud Scheduler, fuori da questo repo) e aggiorna automaticamente `ModelPrice` per i modelli OpenRouter — la revisione manuale del CSV serve solo per piani, tool e costanti economiche.
- Rivedere comunque le costanti economiche e il set di modelli curati **trimestralmente**.
- Il margine sostenibile assume **utilizzo medio 15–25%** del grant mensile e prevalentemente su modelli fast; un uso pesante di `managed-plan`/modelli premium eroda rapidamente il margine — mitigare con rate limit, upsell a tier superiore o overage.

## Known limitations / operational notes

Note emerse dalla review della PR #3 (pricing sync):

1. **Crediti PRO/ULTRA manuali** — Il job `credits-grant` concede crediti solo ai tier in `GRANT_TIERS` (attualmente `FREE`). PRO e ULTRA paganti ricevono il grant dal webhook Stripe `invoice.paid`. Account con tier PRO/ULTRA impostato a mano (test, omaggio, trial interni) **non** ricevono crediti automatici da nessuna delle due fonti: serve un grant manuale via admin o una subscription Stripe attiva.

2. **`ToolPrice.active`** — `active: false` non disabilita il tool. `findToolPrice` filtra le righe attive; se nessuna riga attiva esiste, i servizi (`web_fetch`, `web_search`, …) fanno fallback sulla costante hardcoded in codice. Per disabilitare un tool usare feature flags / tier policy (`allowedTools`), non il flag `active`.

3. **Modelli legacy** — Preferenze salvate su id deprecati (`gpt-4o`, `claude-3-5-sonnet`, …) restituiscono `unknown_model` dal gateway. Il client desktop dovrebbe tornare a `managed-plan` quando il modello sparisce dal picker (follow-up lato client `strata/`).

4. **Alias e fallback gestiti** — `managed-plan` risolve Standard (`anthropic/claude-sonnet-5.5`) su ogni tier; Lite (`anthropic/claude-haiku-5.5`) resta selezionabile in modo esplicito. Gli id ritirati (`google/gemini-3.5-flash`, `anthropic/claude-sonnet-4.6`, `anthropic/claude-opus-4.7`) vengono rimappati sul successore (`currentModelId`). Il fallback Auto è limitato ai soli modelli curati accessibili al tier e il settlement usa il modello effettivamente servito; non usare `openrouter/auto` come modello selezionabile dal client.

## Owner

Team prodotto / finance — proposta revisione via MR su `strata-be`.
