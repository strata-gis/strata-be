# Confini tra AgentRun, AgentJob, GisWorkerRun e DecisionCase

Stato: accettato il 2026-10-13. Chiude la decisione aperta su `AgentRun`, `GisWorkerRun` e `DecisionCase` della roadmap agenti remoti (§0.3).

`AgentRun` resta la busta di policy della sessione desktop: modalità, tool richiesti, approvazione, heartbeat e limite dei giri. Non esegue nulla sul server e non cambia.

`AgentJob` è nuovo: l'esecuzione durevole lato server di una definizione di agente versionata (`agentId`, `agentVersion`). Ha stato proprio (`QUEUED`, `RUNNING`, `AWAITING_APPROVAL`, `SUCCEEDED`, `PARTIAL`, `FAILED`, `CANCELLED`, `EXPIRED`), budget e hold di crediti, lease, tentativi, generazione di dispatch, scadenza e chiave di idempotenza per utente. L'origine è `rest`, `mcp`, `public_api` o `schedule`. Quando nasce da una sessione desktop conserva `agentRunId` per la provenienza. Le operazioni memoizzate stanno in `AgentJobOperation`, gli artifact in `AgentJobArtifact`, le correzioni umane in `AgentJobReview`. Il nome evita la collisione con il modello `AgentRun` esistente e segue il vocabolario dei job asincroni (`DataJob`).

`GisWorkerRun` resta la busta della API pubblica. Un run con kind `agent:<id>` viene soddisfatto da un `AgentJob` collegato; i kind esistenti restano invariati. In futuro lo stesso run potrà essere soddisfatto da un runner locale.

`DecisionCase` non diventa una tabella. Resta il contratto JSON `strata-decision-case/1` già usato dalla discovery: inputRefs, evidenze con fonte, hash, timestamp e metodo, controlli, rischio, review, azione, esito e provenienza versionata. È salvato come artifact `decision-case.json`; `AgentJob.result` ne conserva una copia compatta di soli metadati. Le correzioni seguono `strata-expert-decision/1`.

Livelli di revisione: L0 controlli deterministici, L1 sintesi ripetibili, L2 approvazioni e correzioni umane. L3 non è mai automatico. Le soglie di rischio sono definite per agente e per pack, non globali.

Privacy: `AgentJob.input` non contiene geometrie dell'utente. Un'AOI fornita dall'utente vive solo nell'artifact `input/aoi.geojson`; il DB conserva bbox e sha256. I riferimenti catastali sono dati personali soggetti a retention.
