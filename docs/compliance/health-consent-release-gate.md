# Dati salute e revoca del consenso — decisione e gate pre-utenti esterni

> Le prove del codice e della CI non attestano un collaudo autenticato Production.
> **Gate pre-utenti esterni: NO-GO.** Restano aperti collaudi multi-dispositivo, configurazioni e contratti dei fornitori, validazione giuridica delle basi e della conservazione residua. Questo documento non è un parere legale né una DPIA.

## Stato e gate attuale — Kinde/Workers/D1

**Stato pubblico:** fitness disponibile dal 12/12; [account P4 online-only](../../.agents/rules/account-online-sync.md) dal 17/12, ospite offline. Il deploy non chiude il collaudo con utenti reali né la verifica dei testi pubblici. Prove residue: [lavori ancora aperti](../operations/current-guide.md#lavori-ancora-aperti). Il binding API non concede accesso; le D1 app e Recovery non sono ambienti di prova.

**Correzione gruppo F (05/12, candidata sul branch):** [`KindeAccountEntry`](../../src/components/UI/KindeAccountEntry.tsx) ora richiede una **autodichiarazione 18+ esplicita, inizialmente deselezionata, prima dell'avvio della registrazione hosted**. La dichiarazione si azzera quando si cambia modalità; il login rimane indipendente. Anche il [percorso candidato guest→nuovo account](../../src/components/UI/KindeCandidateGuestTransitionGate.tsx) applica la dichiarazione prima di iniziare l'OAuth, con azzeramento dopo annullamento. Le tre scelte indipendenti del successivo [`KindeInitialConsentForm`](../../src/components/UI/KindeInitialConsentForm.tsx), inclusa la nuova 18+, restano obbligatorie soltanto nel percorso fitness candidato. Il controllo frontend pre-registrazione **non è una prova server-side dell'età**, non impedisce da solo ingressi diretti dal provider e non attesta rilascio o consenso sanitario trusted. Verificare il comportamento Kinde hosted e la corretta trasparenza dell'identità prima degli utenti esterni.

| Area | Condizione necessaria prima del primo utente esterno | Dove ottenere la prova |
|---|---|---|
| Età, privacy e consenso salute | 18+ autodichiarato separatamente, basi art. 6 e 9 e libertà della scelta validate; consenso trusted che non eredita dati/consenso guest. | [Registro trattamenti](processing-record-template.md), [screening DPIA](dpia-screening-template.md), [CF-05](../../.agents/rules/health-cloudflare-candidate.md). |
| Revoca e diritti | Backup pre-revoca facoltativo; revoca bloccante anche offline; distinguere `staged`/`pending`, ACK perso, revoca trusted, job completo e nuovo consenso su archivio vuoto. L'identità Kinde resta dopo sola revoca sanitaria. | [Protocollo revoca e diritti](health-consent-technical-protocol.md), [procedura diritti](data-subject-rights-procedure.md), [lavori ancora aperti](../operations/current-guide.md#lavori-ancora-aperti). |
| Cancellazione e inattività | Account deletion Kinde-last distinta dalla revoca; prova di app + Recovery e anti-resurrection. La policy 12 mesi senza email è configurata in Production (readback 16/12); revisione giuridica e prova del ciclo restano necessarie prima del GO a utenti esterni, senza variazioni di configurazione implicite. | [CF-06](../../.agents/rules/account-cf06-erasure.md), [retention](retention-schedule.md), [lavori ancora aperti](../operations/current-guide.md#lavori-ancora-aperti). |
| Sicurezza e continuità | Cifratura device/cloud, custodia e restore KEK, isolamento proprietario, journal/ACK, guest offline, account online con sospensione e recupero dopo interruzione, concorrenza, failure e recovery provati. Nessuna dichiarazione E2EE non dimostrata. | [Misure tecniche](technical-organizational-measures.md), [guida operativa Cloudflare](../operations/current-guide.md), [lavori ancora aperti](../operations/current-guide.md#lavori-ancora-aperti). |
| Informative e fornitori | Testi/versioni pubblici coerenti con **runtime effettivo**, contratti DPA, subprocessor, trasferimenti e retention verificati; presidio privacy e approvazione professionale. | [Fornitori](vendor-transfer-register.md), [procedura diritti](data-subject-rights-procedure.md) e [riconciliazione informative/runtime](public-notice-runtime-reconciliation.md). |

**Accettazione:** requisiti normativi applicabili documentati nel [dossier compliance](README.md), prove funzionali nei [lavori ancora aperti](../operations/current-guide.md#lavori-ancora-aperti) e decisione esplicita del proprietario. Nessuna riga di questa tabella è una prova di completamento. Aggiornare le versioni legali e i Worker/test coordinatamente se cambiano le informative; non applicare nuove versioni solo in documentazione.

## Decisioni di prodotto per la beta pubblica (6 novembre 2026)

- La **beta pubblica prevista** dovrà offrire l'applicazione completa, non una variante limitata: senza introdurre restrizioni artificiali alle funzioni. Dal 23/12/2026 (PO) la registrazione richiede un codice invito; la modalità ospite resta libera. L'esposizione pubblica del fitness è distinta dall'accettazione sanitaria e legale per utenti reali. La dicitura beta non esonera dagli obblighi GDPR o dai requisiti di sicurezza.
- Nella beta pubblica prevista i partecipanti potranno inserire **dati personali reali**, inclusi dati che possono rientrare nell'art. 9 GDPR: il gate legale e i collaudi di Production restano quindi obbligatori **prima** dell'apertura a terzi.
- Maggiore età: dichiarazione esplicita **18+ separata** dall'accettazione dei termini e dal consenso salute, senza raccogliere data di nascita o documento. È un'autodichiarazione, **non** una verifica anagrafica forte.
- La **modalità ospite** continua a usare soltanto il vault locale e rimane disponibile. Nessun consenso o dato guest è automaticamente attribuito a un nuovo account. La revoca guest avvia la pulizia locale tramite logout protetto; in caso di interruzione il marker blocca le scritture e resta un'azione esplicita di recupero, non una conferma di cancellazione. [UI](../../src/components/SettingsView.tsx) e [E2E guest](../../e2e/health/health-consent-suspended.spec.ts).
- **Nessun reset alla fine della beta:** tutti i dati creati nella baseline supportata devono rimanere disponibili attraverso le release, salvo cancellazione avviata dall'utente, revoca del consenso o futura policy d'inattività effettivamente implementata e giuridicamente validata.
- La politica decisa per l'inattività dell'account (12 mesi, attività autenticata online, senza email di preavviso) è analizzata nel [piano di conservazione](retention-schedule.md). L'account richiede una connessione, mentre guest non ha scadenza cloud. Il termine decorre dalla creazione verificata se mai utilizzato, altrimenti dall'ultima attività rilevata. La scelta del PO non sostituisce la revisione legale né autorizza sperimentazioni distruttive in Production. Stato dello scheduler e prove di cancellazione: scheda retention e [lavori ancora aperti](../operations/current-guide.md#lavori-ancora-aperti).

**Fonti tecniche:** [AGENTS](../../AGENTS.md), [consenso salute](../../.agents/rules/health-consent.md), [protocollo distribuito](health-consent-technical-protocol.md), [retention](retention-schedule.md).

## Contesto

La PWA tratta allenamento, alimentazione, misurazioni corporee, sonno e annotazioni sul dolore; a seconda del contenuto e del contesto, alcuni dati possono rientrare nelle categorie particolari dell'art. 9 GDPR. Le basi dei singoli trattamenti richiedono valutazione ex art. 6 e, quando applicabile, art. 9, oltre alla libertà del consenso secondo l'art. 7. La protezione tecnica dei dati non costituisce una base giuridica autonoma per conservarli.

Fonti per la revisione: [GDPR, artt. 6, 7, 9, 13, 17 e 25](https://eur-lex.europa.eu/eli/reg/2016/679/oj); [EDPB, Linee guida 05/2020](https://www.edpb.europa.eu/documents/guideline/guidelines-052020-on-consent-under-regulation-2016679_en); [Garante Privacy, principi fondamentali](https://garanteprivacy.it/web/guest/home/principi-fondamentali-del-trattamento).

## Decisione di revoca ed erasure

Il percorso prevede backup JSON facoltativo prima della revoca, sospensione immediata (anche offline), revoca trusted con accodamento dell'erasure, prova terminale app + Recovery e pulizia locale sotto lock owner-scoped. L'identità Kinde resta in caso di sola revoca sanitaria. Guest: purge solo locale, con nuova generazione a un successivo ingresso. Nessuna riaccettazione offline sul vecchio archivio né modalità fitness ridotta. L'export rights-only non garantisce completezza durante il job; non giustifica retention indefinita. Il [protocollo corrente](health-consent-technical-protocol.md) e CF-05/06 disciplinano prove e failure path.

## Invarianti di sicurezza

- Revoca locale, stato server e cancellazione terminata sono prove distinte. Non permettere a client, tab, token, snapshot o journal obsoleti di ripubblicare la generazione cancellata.
- Il campo business `UserData.legalConsent` non sostituisce il marker trusted server-only. Verificare UID, epoch Auth, revisione, sessione e versioni legali nei boundary previsti.
- Il job completa l'inventario dei dati applicativi, verifica i residui inattesi e non distrugge la chiave cloud prima della finalizzazione. Ricevute e fence restano disponibili per recovery e prevenzione del replay.
- La pulizia locale può coinvolgere soltanto l'owner attestato e richiede receipt valida e lock. Nessuna purga dedotta dal solo stato UI, da un timeout o da un errore di rete.
- Dispositivi permanentemente offline, file JSON/CSV esportati e copie nei provider non sono cancellabili automaticamente dal client: documentare questi limiti senza promettere cancellazione universale.
- Revoca e cancellazione dei dati fitness sono accoppiate nel flusso attuale; **cancellazione dell'identità Kinde è distinta**. Una modifica materiale alla UI/informativa richiede rivalutazione di `LEGAL_VERSIONS.privacy`.

## Regressioni CRITICAL e prove necessarie

- Consenso iniziale, revoca offline e ritorno online, sospensione di workout, mutazioni e scritture in volo.
- Concorrenza multi-tab/device, variazione di UID/epoch Auth, sessioni scadute, autorizzazione trusted indisponibile, richieste stantie e ack perduti.
- Job e stati terminali verificati, lease, retry/scheduler, residui imprevisti, chiave cloud rimossa solo dopo verifica.
- Pulizia owner-scoped, dati di altri proprietari intatti, recovery locale, assenza di replay da vecchi journal/backup e re-consenso solo su archivio vuoto.
- Guest, guest→account, logout, export precedente alla revoca e account deletion separata.
- Test di enforcement Worker/SQL/Recovery, CI canonica exact-SHA, accessibilità e UI su dispositivi, temi e viewport pertinenti.

## Evidenze e verifiche prima dell'apertura

- [ ] Collaudo end-to-end autenticato con dati sintetici su dispositivi distinti, inclusi fallimenti, retry, copie offline, erasure e chiave cloud. CI e deploy non sostituiscono il runtime.
- [ ] DPA, subprocessori, localizzazione, trasferimenti, log, email/OAuth e retention dei fornitori effettivamente utilizzati; eventuali obblighi residui nel [registro fornitori](vendor-transfer-register.md).
- [ ] Matrice per finalità con artt. 6 e 9, minimizzazione e termini motivati per marker/ricevute/identità/copie provider, procedura diritti e screening DPIA validati da professionista competente.
- [ ] Informative pubbliche e documenti approvati per utenti esterni; decisione GO motivata e gate tecnici distinti.

Riferimenti operativi: [procedura diritti](data-subject-rights-procedure.md), [retention](retention-schedule.md), [fornitori](vendor-transfer-register.md), [protocollo](health-consent-technical-protocol.md), [E2E e Production](../operations/e2e-reliability.md).
