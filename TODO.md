# Da fare — TheLogBook

Lista dei lavori discussi. Una voce aperta non autorizza modifiche al codice, merge o deploy.

## Un solo flusso per gli account

- [ ] Mappare su TST il codice delle repliche P3: distinguere ciò che serve solo al vecchio flusso da ciò che è ancora usato per account online, ospite, cifratura e recupero.
- [ ] Dopo conferma, ritirare il codice esclusivo di P3 (compreso il limite di cinque repliche) e i suoi test specifici. Non modificare database o migrazioni in questa fase.
- [ ] Tenere una sola logica per gli account: dato online come riferimento, una sola sessione attiva, bozze locali cifrate. La modalità ospite resta separata e le versioni dei formati di backup restano indipendenti.
- [ ] Dopo il ritiro, verificare accesso, cambio sessione, isolamento tra account, consenso e recupero. Valutare se sostituire il giro dei sei browser mantenendo queste verifiche e il controllo che l’accesso non registri repliche. Finché resta il vecchio percorso, non togliere il test.
- [ ] Allineare commenti e documenti alla logica rimasta, senza reintrodurre istruzioni obsolete.

## Collaudo ancora da fare

- [ ] Provare su un iPhone reale, aprendo TheLogBook dall’icona, la gestione silenziosa della vecchia bozza e la segnalazione di un nuovo salvataggio non confermato. Usare un ambiente di prova e dati finti.
