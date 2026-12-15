# Registro delle attività di trattamento — TheLogBook (bozza Art. 30 GDPR)

> Matrice interna per la validazione pre-utenti esterni, ricognizione del 1 dicembre 2026. Non è un registro approvato né una dichiarazione di conformità. Le basi giuridiche e i periodi indicati come candidati non sono stati validati. Il cutover fitness pubblico è distinto dall'accettazione legale e funzionale. Lo stato corrente del servizio è in #1063.

## Intestazione e perimetro

- **Titolare dichiarato dal product owner:** Gerardo Califano, persona fisica, servizio gratuito. Ruolo da validare: [valutazione del titolare](controller-role-decision.md).
- **Contatto:** thelogbook.privacy@gmail.com (funzionamento attestato dal PO il 5/11/2026; monitoraggio operativo non verificato). Recapito postale: **da valutare**.
- **DPO:** applicabilità da valutare mediante [scheda dedicata](dpo-assessment-template.md).
- **Interessati previsti:** soli maggiorenni, principalmente residenti in Italia senza blocchi geografici, autodichiarazione 18+ distinta da Termini e consenso salute; nessuna verifica anagrafica forte.
- **Destinatari:** Kinde per autenticazione, Cloudflare per infrastruttura e D1, Google solo per Sign-In facoltativo e separatamente per la casella privacy. [Fornitori e trasferimenti](vendor-transfer-register.md). Il ruolo contrattuale di ogni fornitore rimane da accertare.
- **Perimetro del trattamento:** guest locale offline; account Kinde con fitness online, una sessione applicativa, archivio cloud cifrato, copie locali necessarie alla continuità. Il registro descrive il prodotto definitivo; aggiornare le righe soltanto quando mutano materialmente finalità, categorie, destinatari, trasferimenti, retention o misure. Verificare i flussi effettivi prima della pubblicazione.
- **Responsabile del registro:** il titolare persona fisica già identificato; versione tecnica del 15/12/2026, approvazione finale e prove contrattuali/retention ancora aperte.

## Matrice dei trattamenti e dei dataset

Nelle colonne Art. 6 e Art. 9, «candidato» indica una **ipotesi da validare** (necessità e proporzionalità incluse), non una base giuridica approvata. I diritti degli artt. 12–22 vanno valutati per ciascuna finalità, anche in assenza di funzioni automatiche nell'app. Conservazione e copie sono dettagliate nella [matrice retention](retention-schedule.md).

| Dataset / trattamento | Finalità e soggetti che possono accedervi | Art. 6 da validare | Art. 9, se pertinente | Durata / evento di cancellazione e prova mancante |
|---|---|---|---|---|
| Visite e richieste HTTP delle pagine pubbliche | Erogazione, sicurezza; Cloudflare può vedere metadati di rete | 6(1)(b) o 6(1)(f) secondo singola finalità, candidati | Normalmente non previsto, verificare URL/log | Retention edge, accessi e copie Cloudflare non verificati |
| Account email/password e Google Sign-In facoltativo | Registrazione, verifica/reset, login; Kinde, Google se scelto | 6(1)(b) candidato per necessità di accesso; valutare altri trattamenti Kinde | Non previsto per la sola identità, salvo dati particolari incidentalmente forniti | Account fino a cancellazione; backup/log Kinde non quantificati |
| Sessioni, autenticazione e prevenzione abusi | Cookie/sessione, epoch, IP e limiti; Kinde e Workers | 6(1)(b) e/o 6(1)(f) candidati secondo necessità e bilanciamento | Non previsto, salvo contenuti indebiti nei log | TTL, logs e backup da verificare, distinguendoli dall'account |
| Autodichiarazione 18+ e versioni Termini | Limitare l'accesso, prova della scelta; app/server ove attivati | 6(1)(b) o 6(1)(f) candidati | Non previsto | Minimo necessario per accountability; durata da motivare |
| Ospite: fitness, bozze, journal e vault sul dispositivo | Utilizzo locale da parte dell'interessato; browser/dispositivo, senza replica cloud guest | Valutare ruolo del gestore, eventuale 6(1)(b) se pertinente | Potenziali dati salute, condizione da determinare; consenso guest distinto | Fino a eliminazione protetta o perdita dell'archivio locale; non promettere eliminazione di copie autonome |
| Fitness account: allenamento, nutrizione, misure, sonno, dolore, profilo | Consultazione, sincronizzazione cifrata e recovery; dispositivo e target Worker/D1 owner-scoped | 6(1)(b) candidato se strettamente necessario all'erogazione delle singole funzioni | 9(2)(a) consenso esplicito separato, libertà e revoca da validare | Revoca trusted, cancellazione account o inattività; trattamento fitness v2 distribuito secondo #1063; collaudo funzionale e GO legale distinti |
| Journal di sync, ACK, token di idempotenza, stati di replica | Integrità, recupero dopo interruzioni, conflitti, isolamento proprietario; dispositivo e Worker/D1 | 6(1)(b) o 6(1)(f) candidati | Possibile inferenza di salute da metadati; minimizzare e verificare | Durata dipendente da ACK, tombstone e anti-replay, non automaticamente uguale al payload |
| Consenso salute, revoca, versioni e marker Recovery | Registrare scelte, impedire replay/resurrection, accountability; server trusted e dispositivo | 6(1)(c) ove vi sia preciso obbligo, oppure 6(1)(f) previo bilanciamento: **da motivare** | La stessa prova può rivelare trattamento sanitario; condizione residua da validare | Minimo necessario dopo revoca; durata/versioni e accessi da approvare |
| Job di cancellazione, ricevute, proof di erasure e capability di recupero | Cancellazione verificabile, recovery e deduplicazione; Worker/D1 Recovery | 6(1)(c) e/o 6(1)(f) da motivare caso per caso | Verificare metadata sanitari e minimizzazione | TTL e cleanup nel candidato da provare; nessuna equivalenza con 30 giorni del legacy |
| Attività autenticata online e cancellazione per inattività | Scadenza amministrativa dell'account, anti-cancellazione erronea; Worker/D1 | Necessità contrattuale o 6(1)(f) da valutare | Non previsto direttamente, verificare inferenze | **Decisione prodotto 12 mesi UTC senza attività online**, inclusa consultazione, nessuna email; decisione da validare legalmente; scheduler configurato secondo #1063, ciclo reale completo non dimostrato |
| Esportazione JSON/CSV e copie su dispositivi offline | Portabilità/backup scelto dall'utente; browser e destinatario scelto dall'utente | 6(1)(b) e/o 6(1)(c) secondo diritto esercitato, candidati | 9(2)(a) se si trattano dati salute prima della revoca, da validare | File esportati in chiaro e dispositivi mai riconnessi fuori dalla cancellazione remota |
| Log provider, email di accesso e backup/PITR | Protezione, continuità e supporto tecnico; Cloudflare, Kinde, loro subprocessori | Per trattamento: 6(1)(b), 6(1)(f) o 6(1)(c) da confermare | Evitare dati salute nei log; potenziale inferenza da identificativi e metadati | Verificare policy effettive e trasferimenti extra SEE; D1 EU non copre Worker/log/email |
| Statistiche native dei fornitori | Consultazione dei soli aggregati Kinde (account) e Cloudflare (traffico/infrastruttura); conoscenza dell'utilizzo e dimensionamento | 6(1)(f) candidato per trattamento sottostante ove imputabile al gestore, da motivare con LIA | Non trattare dati salute per statistiche | Nessun nuovo beacon, cookie statistico, export individuale o storico applicativo; verificare dataset/retention provider |
| Richieste diritti e incidenti inviate alla casella Gmail consumer | Risposta e prova minima di gestione; gestore e Google per la casella | 6(1)(c) se obbligo applicabile; eventuale tutela di diritti da motivare | Può contenere dati salute comunicati spontaneamente; minimizzare | Durata del case file e cancellazione email da definire; nessun DPA Gmail consumer |

## Integrazioni di perimetro Art. 30

| Trattamento / categorie interessati | Destinatari, finalità e dati | Termine o criterio |
|---|---|---|
| Contatto privacy e assistenza di utenti o altri richiedenti (anche senza account) | Titolare e Google Gmail consumer; recapito, testo della richiesta, dati minimi per identificazione e risposta; possibili informazioni particolari incidentali | Istruttoria fino all'esito; prova minima separata secondo [retention](retention-schedule.md). Base art. 6(1)(c) per diritti dovuti, distinta dall'assistenza ordinaria; condizione art. 9 da verificare se necessaria. |
| Incidenti e violazioni che coinvolgono persone identificabili | Titolare, fornitori pertinenti, autorità e interessati ove previsto; categorie e conseguenze, cronologia, misure e prova delle notifiche | Art. 33(5): registro minimo delle violazioni; durata motivata separatamente dalle copie di evidenze, senza archivi sanitari duplicati. |
| Amministrazione del dominio | IONOS/registro .me, contatti del registrante per registrazione/rinnovo; eventuali dati utenti solo per un ulteriore flusso effettivamente accertato | Distinguere dati amministrativi del titolare dai trattamenti effettuati per utenti; verificare servizio posta e ruolo concreto prima di includere dati visitatori. [Due diligence](vendor-dpa-due-diligence.md). |

**Categorie di interessati:** utenti ospiti, utenti account e visitatori anche senza account; persone che presentano richieste o sono interessate da incidenti. Dati di terzi eventualmente inseriti dall'utente non costituiscono una finalità autorizzata di gestione professionale; valutare responsabilità, art. 14 e art. 6/9/28 ove applicabili.

**Destinatari e trasferimenti:** Cloudflare (D1 app/Recovery UE osservate; edge/log/supporto non necessariamente UE), Kinde (tenant Irlanda e servizio email AWS Australia dichiarato), Google Sign-In facoltativo e Gmail consumer separato (trattamenti e trasferimenti da verificare), altri destinatari solo se effettivamente coinvolti. Le garanzie e i paesi specifici sono nel [registro fornitori](vendor-transfer-register.md) e nella [due diligence](vendor-dpa-due-diligence.md); non considerare complete le voci con meccanismo ancora sconosciuto. Le autorità possono ricevere dati nei casi previsti dalla legge.

**Descrizione generale delle misure art. 30(1)(g), art. 32:** cifratura di archivi locali e cloud con chiavi distinte, isolamento degli account e autorizzazione server, sessione unica e difese CSRF, accessi amministrativi minimizzati, separazione Recovery e protezione dai ripristini indebiti, portabilità e percorsi separati di revoca/cancellazione, minimizzazione dei log e procedure incidenti/diritti. Le [TOM](technical-organizational-measures.md) dettagliano misure e prove; non dichiarare efficacia end-to-end soltanto dal codice o dai test.

## Completezza del registro Art. 30 e responsabilità di aggiornamento

La matrice per dataset è uno strumento interno di **analisi**, ma prima di qualificarla come registro firmato verificare che per i trattamenti effettivi riporti nome/contatti del titolare e dell'eventuale DPO, finalità, categorie interessati/dati, destinatari, trasferimenti verso paesi terzi **con garanzie concrete**, termini di cancellazione ove possibile e descrizione generale delle misure tecniche/organizzative. Distinguere registrazioni del titolare e del responsabile quando applicabile; un URL al provider non prova una specifica garanzia di trasferimento.

**Obbligo del registro:** il trattamento fitness previsto è non occasionale e può comprendere categorie particolari; l'art. 30(5) non consente di invocare l'esenzione sotto i 250 addetti. L'art. 30(5) prevede eccezioni, incluse attività non occasionali, rischio e trattamento di categorie particolari: gli utenti esterni possono rendere il registro necessario anche con un solo gestore. [Garante — Registro delle attività](https://www.garanteprivacy.it/registro-delle-attivita-di-trattamento).

**Responsabile degli aggiornamenti:** il titolare; aggiornare a ogni cambio di finalità, dati, fornitori, trasferimenti o conservazione. Istruttoria 15/12/2026; data/versione approvata da registrare. Nessuna firma è dichiarata presente.

## Istruttoria per finalità e separazione delle basi

La [valutazione Art. 6/9 con eventuale LIA](legal-basis-assessment.md) esamina, per ciascuna riga, necessità del contratto, obbligo legale specifico, interesse legittimo bilanciato e trattamento sanitario anche **dopo revoca**. Non approva da sola le ipotesi della matrice. La [DPIA preliminare](dpia-risk-assessment-draft.md) identifica gli scenari di danno; probabilità, gravità e rischio residuo restano da valutare sulla baseline verificata.

Secondo le [FAQ del Garante sul registro](https://www.garanteprivacy.it/registro-delle-attivita-di-trattamento), un numero ridotto di addetti non elimina automaticamente la necessità di un registro se si trattano categorie particolari o trattamenti non occasionali; confermare il perimetro giuridico e la versione firmata del registro.

## Principi di decisione prima del rilascio

1. **Art. 6 e art. 9 sono piani distinti.** Il consenso esplicito art. 9(2)(a) non sostituisce una base art. 6; la semplice disponibilità della funzione non prova necessità ex art. 6(1)(b). Valutare libertà del consenso e conseguenze del diniego ai sensi dell'art. 7.
2. **Ospite e account non condividono automaticamente né dati né consenso.** Revoca salute e cancellazione account sono operazioni diverse: la prima deve bloccare fitness e richiedere erasure trusted, senza distruggere automaticamente l'identità Kinde.
3. **La retention tecnica non giustifica da sola la conservazione.** Distinguere payload sanitari, copie di backup, prove residue, marker anti-resurrection, log, email e file dell'utente; assegnare finalità, TTL, accessi e base per ogni categoria.
4. **Accessi e diritti:** niente accessi coach/palestra o condivisione tra account; verificare tecnicamente account/owner, diritto di accesso e rettifica, limitazione, opposizione, portabilità e cancellazione con la [procedura diritti](data-subject-rights-procedure.md). Esportazione e pulsante elimina non dimostrano l'evasione completa.
5. **Dipendenze esterne:** D1 app e Recovery con jurisdiction EU osservata, ma non Worker/log/email. DPA e trasferimenti da accertare secondo il [registro fornitori](vendor-transfer-register.md).
6. **Screening:** la [scheda DPIA](dpia-screening-template.md) propone cautelativamente una DPIA completa prima del fitness esterno; decisione obbligatorietà, misure residue ed eventuale consultazione vanno validate da professionista.

## Tracciabilità e revisione

- Verificato su GitHub main fdf8dcf833c4ffd4ed6e633240b483800c3aeab7 (01/12/2026): AGENTS, regole consenso/telemetria/erasure, pagine Privacy/Termini e quadro Cloudflare. La verifica del repository **non** prova l'uso da parte di utenti esterni.
- Readback Cloudflare in sola lettura (01/12/2026): due D1 TheLogBook Production con jurisdiction eu; quattro Worker TheLogBook elencati. Nessun test D1 scrittura o audit dei dati/log.
- Fonti normative da sottoporre a validazione: [GDPR artt. 6–9, 12–22, 30, 35](https://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX:32016R0679), [EDPB diritto d'accesso](https://www.edpb.europa.eu/documents/guideline/guidelines-012022-on-data-subject-rights-right-of-access_it), [Garante DPIA](https://www.garanteprivacy.it/valutazione-d-impatto-della-protezione-dei-dati-dpia-).
- **Revisioni legali richieste:** valutazione ruolo, basi per ciascuna riga, minimizzazione, DPIA, retention, contratti, diritti e versioni pubbliche. Data/firma del revisore: **mancanti**.
