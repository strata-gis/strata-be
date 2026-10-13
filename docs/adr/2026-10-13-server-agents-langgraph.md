# Agenti lato server con LangGraph.js

Stato: accettato il 2026-10-13. Aggiorna la decisione architetturale di B9 (luglio 2026).

Contesto. A luglio 2026 LangGraph e Mastra sono stati valutati e scartati per il loop agente del desktop, che resta custom in `qgsaiagentsessionmanager`. Il backend oggi non esegue agenti: inoltra le chiamate LLM con crediti ed esegue job deterministici (discovery, datahub, trees, drawings). Per lo screening dei vincoli e per i job programmati o in serie servono agenti che girano sul server senza un desktop aperto.

Decisione. I grafi lato server usano `@langchain/langgraph ^1.4` con `@langchain/core ^1.2`, senza mischiare `@langchain/core` 0.x. Il loop agente del desktop non cambia. Non si adottano SDK dei provider: ogni chiamata LLM passa dal gateway Strata tramite una porta strutturale `ChatModelPort`, così entitlement, rate limit e crediti restano in un solo punto. Non si usano checkpointer di LangGraph: `langgraph-checkpoint-postgres` richiede un driver `pg` diretto e tabelle proprie, e `BaseCheckpointSaver` richiede una sottoclasse, entrambi vietati dalle regole del repo. La durabilità è un journal di operazioni in Prisma: ogni effetto collaterale di un nodo passa da `op(key, fn)`, memoizzato per job e chiave, con hash dell'input. La ripresa rilancia il grafo da START e i nodi già completati restituiscono il risultato salvato. Un gate umano è un nodo che termina il grafo con `awaiting_approval`; l'approvazione rimette il job in coda. Il grafo resta dietro `AgentDefinition.createRunner()` per poterlo sostituire.

Privacy. `@langchain/core` dipende da `langsmith`: l'avvio fallisce se `LANGSMITH_TRACING` o `LANGCHAIN_TRACING_V2` valgono `true`. Prompt, output del modello e geometrie non entrano in colonne del database né negli eventi: gli output dell'LLM e quelli che contengono chiavi GIS vengono scritti come artifact e il DB conserva solo percorso e sha256.

Spike del 2026-10-13 (progetto separato con il `tsconfig.json` del backend, TypeScript 6, NodeNext, strict): `@langchain/langgraph` 1.5.0 e `@langchain/core` 1.2.17 si installano con 21 pacchetti e circa 65 MB, senza conflitti con `zod` 4.6.5 già presente. Typecheck strict senza errori. Verificati: arresto al gate e ripresa dopo approvazione, rilancio con nodi memoizzati senza riesecuzione, propagazione di `AbortSignal` fino al modello, nessuna chiamata di rete senza variabili di tracing, blocco all'avvio con tracing attivo.

Conseguenze. Nuova dipendenza approvata dal maintainer. Il workflow resta prioritario rispetto all'agente: sezioni, verdetti e numeri sono deterministici e l'LLM scrive solo testo citato su evidenze già calcolate. Nessun loop di tool calling libero né multi-agente sul server nella prima release.

Esclusi: LangSmith, checkpointer LangGraph, provider SDK, modifica del loop desktop.
