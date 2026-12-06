# Due diligence contrattuale dei fornitori — istruttoria LEGAL-3

> **Matrice interna di documenti pubblici e prove tenant-specific mancanti, non un DPA firmato.** Ricognizione 1 dicembre 2026 sul perimetro di [registro fornitori](vendor-transfer-register.md). Il ruolo di titolare/responsabile dipende dalle attività **effettive** e dai contratti applicabili, non dalla sola definizione nel sito del vendor. Questa scheda non autorizza nuove connessioni, comunicazioni a provider, piani a pagamento o cambi di servizio.

## Criterio di verifica e conservazione delle prove

Per ogni fornitore: (1) servizio/scope realmente usato; (2) entità contrattuale e ruolo per ogni finalità; (3) accordo art. 28 e sue condizioni di applicazione; (4) subprocessori effettivi e paesi; (5) trasferimenti extra SEE e relativo strumento art. 44–49; (6) log, backup, accessi, retention/erasure e incident notification; (7) accettazione o applicabilità verificabile nel **tenant concreto**. Distinguere *testo pubblico disponibile* da *accettazione/contratto applicabile dimostrato*.

Le copie dei documenti o gli identificatori di adesione, se presenti, si archiviano in un **registro riservato** con data, versione, piano e custode; non pubblicare contratti privati, nomi/UID di utenti, segreti o screenshot di console sensibili in repository e issue. Una lettura della pagina del vendor non prova il contratto sul piano Free né la reale configurazione Production.

## Matrice provider e questioni non risolte

| Destinatario e flusso | Evidenza **pubblica** verificata il 01/12/2026 | Prova specifica non ancora acquisita | Esito |
|---|---|---|---|
| **Cloudflare Workers / Static Assets / D1 app + Recovery**: richieste HTTP, eventuale ciphertext, marker e metadati | [DPA Cloudflare](https://www.cloudflare.com/cloudflare-customer-dpa/) v6.4 dal 03/04/2026 per i trattamenti in qualità di processor, con riferimenti a SCC e [lista subprocessori](https://www.cloudflare.com/gdpr/subprocessors/). [D1 jurisdiction](https://developers.cloudflare.com/d1/configuration/data-location/) vincola database, **non** regioni di accesso Workers. [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) indica 7 giorni Free, 30 giorni Paid quando pertinente. | Identità del contraente e termini effettivamente applicabili all'account/piano; dati personali su edge/log/supporto; trattamenti separati come titolare se previsti; trasferimenti e versioni SCC; retention per copia e per D1; privilegi, subprocessor list e canale incidenti; stato piano verificato da provider. | **DPA pubblico disponibile, applicabilità concreta non documentata** |
| **Kinde identity-only**: credenziali, email, reset, OAuth, eventi | [GDPR Kinde](https://docs.kinde.com/trust-center/privacy-and-compliance/gdpr/) e [subprocessori](https://docs.kinde.com/trust-center/privacy-and-compliance/sub-processors/) indicano di richiedere DPA a support@kinde.com; il [Trust Center](https://trust.kinde.com/) prevede accesso a documenti e richiesta GDPR DPA. [Security at Kinde](https://docs.kinde.com/trust-center/security/security-at-kinde/) afferma residenza dei dati nella regione selezionata, con limiti per metadati di business; non elimina tutti i trasferimenti. | DPA accettato nel tenant `thelogbook`, ruolo per trattamento, legal entity, hosting attuale, subprocessori filtrati per regione **Ireland**, sender **Kinde default**, trasmissione email via AWS Australia, accessi/supporto da altri paesi, SCC/adeguatezza applicabili, periodi di log e backup dopo erasure, canale/notifiche incidente. | **DPA non acquisito; Australia email da chiarire** |
| **Google Sign-In opzionale**: dati identity/OAuth | Kinde e frontend espongono login Google facoltativo; la documentazione pubblica di Google disciplina l'identità, ma il semplice uso di OAuth non implica accesso a Gmail/Drive. | Scope realmente concessi nel tenant e sul consenso finale, ruoli e accordi applicabili al trattamento di identità, paesi, accessi e dati condivisi, cancellazione e relazione con identità Kinde. | **Ruoli e condizioni da valutare** |
| **Gmail consumer per richieste privacy**: mittenti e contenuti anche potenzialmente sanitari | [Google Privacy Help](https://support.google.com/policies/answer/9581826?hl=en) dichiara che per **Gmail/Drive consumer non offre DPA e non opera come processor**; la casella è distinta da Google Sign-In. | Idoneità del canale come servizio consumer (ruoli/trasparenza), protezione/MFA/accessi, supporto a esportazione/cancellazione e limiti provider, retention documentata e recapiti; eventuale **decisione di prodotto** su canale alternativo solo dopo valutazione legale. | **Rischio contrattuale/organizzativo aperto** |
| **Firebase/Vercel legacy** | Rimangono artefatti/codice storico, non sono il backend fitness target. | Inventario effettivo live solo se rilevante al trattamento attuale; nessun reset/dismissione senza verifica e autorizzazione. | **Fuori dal target salvo residui accertati** |

**Readback precedente (30/11–01/12/2026, datato):** Cloudflare due D1 Production separate con `jurisdiction=eu` e quattro Worker; Kinde tenant Europe–Ireland, sender Kinde default e accesso Google facoltativo. Non è stato svolto un nuovo accesso autenticato ai contratti/tenant in questa ricognizione. Il provider può cambiare configurazioni: rifare il readback al GO. Cloudflare DPA **non** equivale a prova che ogni servizio o trattamento sia coperto dal medesimo ruolo.

## Trattamenti internazionali — controllo art. 44–49 da documentare

| Flusso | Giurisdizione certa / da chiarire | Controllo obbligatorio per il revisore |
|---|---|---|
| PWA → D1 app/Recovery | Jurisdiction EU dei database, non degli endpoint Workers/edge | Separare esecuzione/persistenza D1 da transito, log, personale e subprocessori fuori SEE. |
| Kinde Irlanda → invio email Auth | Kinde pubblica AWS **email Australia** con sender default; flusso applicato in tenant da confermare | Individuare entità che trasferisce, dati esportati (anche email/IP), destinazione, strumento di trasferimento idoneo e misure supplementari/TIA quando richieste. Non assumere che «data region Ireland» chiuda il tema. |
| Google OAuth | Servizio Google e regioni per dati di identità non verificate in questa ricognizione | Verificare chi riceve i dati, basi e garanzie appropriate per gli specifici flussi. |
| Casella Gmail consumer | Regime Google consumer, senza DPA da processor | Valutare legalmente se e a quali condizioni usare la casella per richieste contenenti dati sensibili; non trasferire automaticamente ogni messaggio a servizi non approvati. |

Le SCC, il Data Privacy Framework e le decisioni di adeguatezza **non** sono sinonimi. Per ciascun percorso selezionare la garanzia concretamente valida, la sua portata e l'eventuale transfer impact assessment; nessuna SCC è stata esaminata nel tenant. Non assumere un trasferimento illegittimo né una conformità dimostrata dalla sola geografia.

## Domande da porre ai fornitori solo dopo mandato / con idoneo canale

**Kinde:** disponibilità di DPA per il piano Free e identificazione delle parti; subprocessor list filtrata su Ireland + default email; categoria dati e paese AWS email; strumento art. 46/adeguatezza; eventuale TIA; log e backup dopo cancellazione; account deletion API/tempi/receipt; incident notification e contatto security. Non inviare UID, email degli utenti o segreti per ottenere chiarimenti generali.

**Cloudflare:** identificazione dei termini applicabili al conto Free e ai servizi Workers/Static Assets/D1; ruoli per dati dei visitatori, sicurezza, edge e supporto; subprocessori e trasferimenti; conservazione log e backup D1, garanzia di erasure, retention Time Travel e gestione accessi privilegiati (rollback storico non supportato), coerenza con Recovery separata; dati trattati fuori UE nonostante jurisdiction D1; IAM e incident notification.

**Google / Gmail consumer:** chiarire con il revisore giuridico la qualificazione della casella e i doveri del gestore, verifica delle condizioni e misure organizzative realmente possibili. **La mancanza di un DPA consumer non viene risolta semplicemente inventando una firma**; eventuale sostituzione del canale è una decisione separata di prodotto/organizzazione.

## Gate contrattuale da firmare

- [ ] Per ogni flusso, documento applicabile identificato con versione/data/contraente/piano, prova di applicabilità o adesione e ruoli effettivi.
- [ ] Subprocessori rilevanti, paesi, meccanismi di trasferimento e valutazione dei rischi documentati; Kinde email Australia esplicitamente risolto o gestito prima del GO.
- [ ] Retention, log, backup, erasure e assistenza DSR ottenuti dal fornitore o residui resi espliciti in informativa e DPIA.
- [ ] Gmail consumer valutato per idoneità, accessi, tutela dei contenuti e eventuale alternativa decisa dal titolare.
- [ ] Revisione professionale, firma/data `[DA COMPLETARE]`; revisione dei testi pubblici/versioni coordinata dal referente tecnico incaricato, dopo verifica runtime e approvazione competente.
- [ ] Registrare l'esito nel [dossier compliance](README.md) o nel registro operativo pertinente, **senza dati o contratti riservati**.

**Fonti ufficiali:** [GDPR artt. 28 e 44–49](https://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX:32016R0679), [Cloudflare DPA](https://www.cloudflare.com/cloudflare-customer-dpa/), [Kinde subprocessori](https://docs.kinde.com/trust-center/privacy-and-compliance/sub-processors/), [Kinde Trust Center](https://trust.kinde.com/), [Google Gmail consumer](https://support.google.com/policies/answer/9581826?hl=en).
