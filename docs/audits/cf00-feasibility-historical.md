# CF-00 — esito storico del banco di prova sintetico (12 novembre 2026)

Il prototipo isolato `cloudflare/cf00/`, i suoi test e il workflow PR-only dedicato sono stati ritirati nel ciclo di consolidamento della suite: non erano importati dal backend Kinde/Workers/D1 corrente. Il controllo `cf02-freshstart-bootstrap.node.mjs` resta nel gate canonico.

Le prove originarie esercitavano un proprietario sintetico, SQLite e Durable Objects locali o temporanei: non erano test di autenticazione Kinde, di consenso effettivo, della D1 Production né del piano Workers Free del proprietario. Il test Node era seriale per il CAS su SQLite, senza prova di concorrenza multi-PoP.

La [run remota storica #43308065129](https://github.com/gernotfound/logbook/actions/runs/43308065129) ha restituito `NotSupportedError` per PBKDF2 a 600.000 iterazioni nel runtime sperimentale; l'osservazione **non autorizza** la riduzione del costo della KDF. I benchmark usavano latenza wall-clock, non CPU di billing Workers. Il successivo cambio di scelta verso Kinde rende superata la prova di password del prototipo.

I requisiti di fattibilità, quote, antiabuso e misure dei veri flussi rimangono nel tracciamento [CF-00 #1054](https://github.com/gernotfound/logbook/issues/1054): il ritiro del banco di prova **non equivale a completamento o GO**. File e commit rimangono ricostruibili dalla storia Git del repository.
