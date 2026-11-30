# Fornitori, subprocessori e trasferimenti — TheLogBook

**Registro tecnico/legale da validare, NON attestazione GDPR.** Registrare soltanto servizi usati dal codice legacy ancora presente o scelti per la nuova architettura. Localizzazione e condizioni contrattuali richiedono documenti ufficiali e prova nel tenant competente. Il piano Cloudflare è un **fresh start**, senza migrazione di account o dati pre-lancio.

## Fornitori e trattamenti nel perimetro attuale

Il codice e il servizio pubblico hanno ancora confini diversi: la pagina Kinde è disponibile soltanto per l'identità; le funzioni fitness Cloudflare/D1 non hanno un GO pubblico. La tabella distingue il provider scelto dal runtime transitorio, senza dedurre attivazioni dal solo repository.

| Fornitore | Utilizzo e ruolo | Dati e collocazione | Termini e verifiche |
|---|---|---|---|
| **Kinde** | Provider scelto per email/password, login Google, sessione e invii Auth. Responsabile del trattamento per gli utenti esterni secondo la propria policy | Email, identità, eventi/token di accesso e metadati di sicurezza. La regione europea dichiarata è Dublino (selezione riportata dal proprietario, non riletta in questo audit sul tenant). AWS fornisce hosting nella regione selezionata; con email Kinde predefinite AWS è elencata per invio email in **Australia** | DPA specifico da ottenere tramite Trust Center/assistenza; verificare servizio email effettivo, eventuali trasferimenti e garanzie. Audit log consultabili: Free 1 giorno, Pro 7, Plus 14, Scale 30. Questi tempi non dimostrano erasure di profili o backup. Backup almeno giornalieri/PITR, durata residua [VERIFY_PROVIDER] |
| **Cloudflare Workers Static Assets / API** | Frontend pubblico e gateway identity-only attivi; API fitness target non autorizzate al pubblico; Web Analytics Free approvato, non attivato automaticamente | Metadati di richieste, log e infrastruttura; eventuali dati sanitari solo cifrati lato server. Workers e log non sono localizzati dai vincoli geografici D1 | DPA Cloudflare v6.4 dal 03/04/2026, SCC e Data Privacy Framework secondo le relative clausole; accertare accordo applicabile al tenant, configurazione attiva log e trasferimenti. Dal 01/12/2026 nuova retention Observability standard 7 giorni; l'applicabilità al dataset effettivo va confermata |
| **Cloudflare D1 Production** | Due database indipendenti: app e Recovery anti-resurrection, nessun D1 di test TheLogBook al readback provider 30/11/2026 | Entrambi jurisdiction=eu, che limita l'esecuzione e la persistenza D1 nell'UE ma non l'accesso dei Worker da altre regioni. I dati fitness del target sono ciphertext; la Recovery conserva marker di protezione, non è un backup generale | Time Travel di D1: 7 giorni Workers Free, 30 giorni Workers Paid nei DB compatibili. Verificare piano, versione, utilizzo reale, restore/erasure separati della Recovery e altre copie; non attribuire la stessa durata ai marker applicativi |
| **Google — accesso facoltativo** | Identity provider per Google Sign-In intermediato da Kinde | Identificativo, email, eventuali nome/immagine e dati tecnici OAuth; nessuno scope Gmail/Drive/contatti richiesto per il login | Verificare il client/scope effettivo nel provider prima del GO; trattare separatamente i trasferimenti del servizio Google |
| **Google — Gmail personale per privacy** | Casella del titolare per ricevere richieste e corrispondenza, distinta dall'accesso con Google | Identità del mittente, contenuto e metadati delle email; localizzazione e copie secondo la policy Google | Google dichiara che per Gmail consumer **non offre un DPA né agisce da responsabile**. Valutare ruolo, idoneità del canale, misure e criterio di conservazione delle richieste con revisione professionale |
| **Google Firebase legacy** | Auth/Firestore/App Check rimangono in chiamanti non ancora sostituiti; Hosting disabilitato. Non sono previsti per il servizio definitivo | Dati e contratti del precedente boundary ancora nel codice, non del nuovo target | Non considerarli attivi in futuro né dismetterli senza inventario live e GO |
| **Vercel legacy** | Backend precedente sospeso e deploy Git disabilitato; non previsto nel target | Eventuali metadati e credenziali del percorso precedente | Ritiro solo dopo equivalenza funzionale e autorizzazione |
| **GitHub** | Repository e CI, non provider dei dati fitness degli utenti | Commit, metadati sviluppatori e log CI | Verificare condizioni e accessi pertinenti al solo perimetro di sviluppo |

**Evidenze ufficiali consultate (30/11/2026):**
- [Cloudflare D1 Data location](https://developers.cloudflare.com/d1/configuration/data-location/), [Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/), [Observability pricing dal 1° dicembre](https://developers.cloudflare.com/observability/pricing/), [DPA Cloudflare](https://www.cloudflare.com/cloudflare-customer-dpa/).
- [Kinde: regioni](https://docs.kinde.com/get-started/learn-about-kinde/supported-data-regions/), [subprocessori](https://docs.kinde.com/trust-center/privacy-and-compliance/sub-processors/), [audit log](https://docs.kinde.com/manage-users/view-activity/view-audit-log/), [sicurezza e backup](https://docs.kinde.com/trust-center/security/security-at-kinde/).
- [Google: posizione sui DPA per Gmail consumer](https://support.google.com/policies/answer/9581826?hl=it), [dati condivisi con Google Sign-In](https://support.google.com/accounts/answer/12921417?hl=it).
- [Registro operativo Cloudflare](../operations/cloudflare-current-state.md) e verifica API D1 del 30/11/2026. Una successiva lettura di piano/log è stata bloccata da necessità di rinnovo dell'autorizzazione del connettore.

## Checklist obbligatoria prima del GO per ciascun provider effettivo

- [ ] DPA, ruolo (titolare/responsabile) e contatti privacy/security pertinenti al **piano effettivamente utilizzato**.
- [ ] Subprocessori, paesi dei trattamenti, trasferimenti fuori SEE e meccanismi (SCC/DPF/adeguatezza, se applicabili).
- [ ] Retention, backup, log, metadata di rete, cancellazione/portabilità e limiti delle richieste di erasure.
- [ ] Accessi IAM, MFA, risposta agli incidenti, misure tecniche e restrizioni dei token.
- [ ] Consegna e MIME delle email Auth e dei reset, tracciamento e gestione degli scanner.
- [ ] Quote Free, sicurezza antiabuso, fail-closed e blocco di eventuali costi aggiuntivi.
- [ ] Informativa, trattamento dei dati sanitari e consenso esplicito maggiorenni revisionati prima dell'accesso esterno.

## Registro dei trasferimenti — evidenze e condizioni

| Dataset | Origine e destinatari | Localizzazione o trasferimento | Base e prova residua |
|---|---|---|---|
| Account e autenticazione | PWA → Kinde; Google solo se selezionato dall'utente | Regione identità Irlanda secondo configurazione riferita; AWS per email Kinde predefinite in Australia | Acquisire DPA Kinde e confermare SMTP/contratto, paesi e garanzie; leggere tenant |
| Dati fitness cifrati, stato consenso e marker | PWA → Cloudflare Workers / D1 applicativa e Recovery | Database D1 vincolati UE, Worker/edge non necessariamente UE | DPA Cloudflare con SCC/DPF documentati; verificare configurazione e contratto del tenant |
| Log, metadati e statistiche Web Analytics | Richieste al sito → Cloudflare; Auth → Kinde | Trattamenti infrastrutturali possono coinvolgere altre regioni | Verificare log/observability attivi, piano e retention, senza inferire dati sanitari |
| Corrispondenza per diritti privacy | Utente → casella Google Gmail personale del titolare | Trattamento secondo privacy policy Google consumer, non DPA da responsabile | Determinare ruolo, idoneità e criterio organizzativo di conservazione |

Non inserire dati di salute in chiaro, credenziali, token o email personali nel registro. Eliminare un SDK non prova che il provider abbia eliminato automaticamente log o backup pregressi; questi non sono però servizi da ripristinare. La cronologia Git conserva le evidenze rimosse dal contesto operativo.

**Fonti tecniche:** [AGENTS](../../AGENTS.md), [servizi esterni](../../.agents/rules/external-services.md), [registro operativo](../operations/external-services-register.md), [consenso sanitario](health-consent-release-gate.md), [screening DPIA](dpia-screening-template.md).
