# B8 — protocollo decisionale della discovery

Stato: implementato nei branch discovery; abilitazione subordinata ai gate di rilascio.

Il commit `271639a` poteva avviare acquisizioni da un brief senza anteprima verificata. Il nuovo contratto separa ricerca, autorizzazione dell'utente, consegna operativa, copertura dei requisiti e verifica QGIS. La sola presenza di uno ZIP non costituisce successo.

Piani e selezioni espongono `strata-decision-case/1`, compatibile con DecisionCase: inputRefs, proposal, evidence, checks, riskLevel, provenance versionata, review, action e outcome. Il campo tenantId è un namespace dell'utente; non introduce logica cliente. Workspace e dominio `gis-source-discovery` delimitano le review. Non vengono importati pacchetti Frasma OS né modificati `packages/`.

L0 comprende controlli deterministici di area, protocollo, distribuzione, dimensioni, hash e formati. L1 comprende classificazioni ripetibili sulle fonti curate. L2 comprende ambiguità, selezione e correzioni umane. L3 non è certificato automaticamente: un kit di vincoli resta una raccolta di fonti, senza attestazioni normative.

Le correzioni vengono registrate come `strata-expert-decision/1`: proposta precedente, decisione umana, motivo, evidenze, identità e ruolo autenticati, versioni, timestamp ed esito downstream. Non diventano ground truth né modificano il registry condiviso. Una correzione tematica modifica la versione del piano e la copertura, senza superare controlli di protocollo, editore, licenza o area; i run già avviati conservano la selezione storica.

I report desktop sono dichiarazioni del client autenticato (`verifiedByServer: false`), distinti dai controlli del worker. La copertura parziale di un progetto può accompagnare una consegna operativamente riuscita di un sottoinsieme scelto dall'utente.

Il fallback web è limitato ai requisiti mancanti. Pagine e metadati sono contenuto non attendibile; nuove fonti restano nei piani degli utenti. La promozione nel registry richiede la gestione curata esistente.

Esclusi: B10 bibliografia, indicatori NBS, rilevamento alberi, clip raster server, migrazione di stack o monorepo.
