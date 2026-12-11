# Kinde — configurazione e verifiche del provider

**Scopo:** guida stabile per il login TheLogBook. Non contiene checkpoint di PR né attesta la configurazione live. Il dettaglio storico dell'onboarding è nella [cronologia Git](https://github.com/gernotfound/logbook/blob/40f941bdd57e1f6e20dd66363317f1a1000dd1c5/docs/operations/kinde-auth-setup.md); per lo stato operativo usare la [guida corrente](current-guide.md) e l'[issue #1063](https://github.com/gernotfound/logbook/issues/1063). Valgono [AGENTS.md](../../AGENTS.md) e [lifecycle account](../../.agents/rules/account-lifecycle.md).

## Architettura e applicazione

- L'integrazione target utilizza Kinde con applicazione **Back-end web** e un Worker fidato per OAuth Authorization Code, PKCE/state/nonce monouso, sessione applicativa e cookie `HttpOnly`/`Secure`/`SameSite`. Non trasferire lo scambio dei token al browser.
- Sono previsti **email/password** e login **Google social**; la policy prodotto richiede password di **almeno 15 caratteri anche in registrazione/reset**. Non confondere Email Code, Google Workspace/Enterprise e Google Social. Verificare la policy effettiva nel tenant e con prove di signup/reset.
- Il frontend Cloudflare monta l'identità **identity-only**. Login, Google OAuth pubblicato, binding D1, deploy e test sintetici **non abilitano** consenso o dati fitness. Il GO funzionale rimane separato.
- L'owner account deriva dalla prova verificata dell'issuer e del subject Kinde; l'email o un UID inviato dal browser non sostituiscono le prove del callback e dei controlli di autorizzazione. Rispettare epoch, revoca, logout, sessioni e separazione guest/account.

## Ciclo di eliminazione account (CF-06)

Configurazione creata e riletta nel tenant Production il 10–11/12/2026. Non ripetere il provisioning. Verificare nuovamente lo stato live solo quando pertinente; il collaudo reale del lifecycle resta separato.

- Separare l'applicazione OAuth **TheLogBook** (Back-end web) da **TheLogBook Account Lifecycle** (Machine to machine). Quest'ultima è dedicata alla Management API con soli scope `read:users` e `delete:users`; le credenziali Management risiedono esclusivamente nel Worker scheduled privato CF-06.
- Il webhook **TheLogBook Account Deletion** sottoscrive esclusivamente `user.deleted` verso `https://thelogbook.me/api/auth/kinde/deletion/event`. Verificare nel tenant l'evento, lo stato enabled e le chiavi pubbliche JWKS; non creare un secondo webhook o una seconda app M2M per il medesimo scopo. Il piano Free è sufficiente al provisioning osservato, non prova quote o consegna runtime.
- Seguire il [runbook CF-06](cf06-deletion-receipt-and-reconciliation.md) per chiave erasure condivisa, gate, ordine di attivazione, verifica JWT, ricevuta e collaudo. Nessun evento webhook sostituisce le prove di pulizia applicativa e Recovery o autorizza una cancellazione.

## Google OAuth e callback

La **social connection Google di Kinde** usa un client Google OAuth di tipo *Web application*. Verificare nel provider il progetto e il client effettivi, l'associazione univoca all'app TheLogBook e la policy `Verify, then trust`.

- Redirect **Google → Kinde** (da confrontare con Kinde e Google Cloud): `https://thelogbook.kinde.com/login/callback`.
- Redirect **Kinde → Worker TheLogBook**: nella app Back-end web `TheLogBook` sono configurati e riletti in Production l'11/12/2026 esclusivamente `https://thelogbook.me/api/auth/kinde/callback` (login) e `https://thelogbook.me/api/auth/kinde/deletion/callback` (riautenticazione dedicata alla cancellazione). Non ricreare né duplicare il callback; rileggere il tenant e confrontare con il codice prima di modifiche. La registrazione non prova la riautenticazione reale; non riutilizzare il redirect Google né aggiungere `localhost` in Production.
- Limitare gli scope Google all'identità richiesta (`openid`, `email`, `profile`). Branding, pagine pubbliche, dominio e callback richiedono controllo autonomo in Google Auth Platform e, quando pertinente, Search Console.
- La pubblicazione del progetto Google OAuth riferita dal proprietario e i controlli storici di Branding non provano login, email verified, account linking, sessione Kinde o Safari. Verificare i flussi prima dell'apertura.

## Registrazione circoscritta durante C6

Il workflow candidato `TheLogBook C6 test registration` usa il trigger di pre-registrazione Kinde. Durante una finestra autorizzata ammette una sola nuova identità, confrontando l’email dall’evento Kinde con il valore riservato `THELOGBOOK_C6_REGISTRATION_EMAIL`. Configurazione assente, indirizzo estraneo e identità mancante chiudono la registrazione. Il controllo opera prima della creazione del record utente e conserva le verifiche di identità di Kinde e della PWA. [Trigger Kinde](https://docs.kinde.com/workflows/example-workflows/pre-user-registration-workflow/) · [Binding e segreti](https://docs.kinde.com/workflows/configuration/environment-variables-and-secrets/)

Prima di attivarlo, verificare gli account e le sessioni già ammessi, i percorsi amministrativi e gli inviti, oltre alle due connessioni abilitate. Il workflow riguarda le nuove registrazioni, mentre gli account già presenti restano soggetti ai normali controlli. Tenere il fitness chiuso durante le verifiche. Sul reale flusso di registrazione con email/password e Google attestare rifiuto degli estranei e successo della sola identità ammessa, quindi verificare i gate applicativi prima del collaudo sanitario. Nessun indirizzo di collaudo entra nel repository o nei log del workflow.

Il tenant è collegato a `main`. Impostare la configurazione riservata prima del sync autorizzato di Kinde. La pubblicazione e l’eventuale successiva riapertura delle registrazioni seguono i rispettivi mandati. Al termine della finestra, sospendere prima l’ammissione fitness dove richiesto, verificare il readback e poi gestire la disattivazione del workflow nel tenant secondo il piano C6. [Deploy Kinde](https://docs.kinde.com/workflows/manage-workflows/manage-code-and-deployments/) · [Gate #1063](https://github.com/gernotfound/logbook/issues/1063)

## Segreti e sicurezza

Nel novembre 2026 una schermata di onboarding aveva mostrato un **Kinde Client Secret**; il proprietario ne ha dichiarato la rotazione il 14/11. L'affermazione non è un readback di revoca del valore precedente. Non diffondere mai i valori o ripetere una rotazione senza motivo e autorizzazione; verificare le implicazioni del provider quando pertinente.

Il secret Kinde server-side vive solo nel provider di esecuzione autorizzato; il secret OAuth Google va solo nella configurazione social Kinde. Nessun segreto in codice, Vite, repository, GitHub Actions non previsto, issue o screenshot. Evitare progetti OAuth aggiuntivi o duplicazioni dell'applicazione senza una decisione motivata.

## Preflight prima del GO

Verificare nel tenant l'applicazione e i callback effettivi, l'unicità della connessione Google, la policy password 15+, verifica e reset email, nonce/state/PKCE, gestione errori e annullamento, CSRF/cookie, revoca/logout, account deletion Kinde-last, MFA e antiabuso, permessi Management minimi, privacy/DPA/retention, limiti Free, Safari/iOS, concorrenza account e Recovery. Usare test sintetici e autorizzazioni adatte, mai dati Production per prove distruttive.

**Documentazione primaria:** [Kinde Google social sign-in](https://docs.kinde.com/authenticate/social-sign-in/google/), [Kinde senza SDK](https://docs.kinde.com/developer-tools/about/using-kinde-without-an-sdk/), [Google Auth Platform](https://support.google.com/cloud/answer/15544987?hl=en), [Google OAuth client](https://support.google.com/cloud/answer/15549257?hl=en).
