# HomeTwin Web

La casa di HomeTwin nel browser, servita dal tuo Home Assistant: sempre accesa,
riparte da sola con HA, niente Mac da tenere acceso.

## Configurazione

- **homeId** e **requestId**: li dà l'app HomeTwin quando colleghi la versione web
  alla Casa (Impostazioni → HomeTwin Web).
- **meter** (facoltativo): il sensore di potenza del contatore generale, se non
  viene riconosciuto da solo.
- **pin** (facoltativo): PIN per l'accesso diretto dall'iPad sulla porta 8088.
  Se manca ne viene generato uno al primo avvio (lo trovi nel registro).
- **userName** (facoltativo): il nome con cui compaiono i comandi dati dal web.

## Accesso

- Dentro Home Assistant: voce **HomeTwin** nella barra laterale. Vale il login di
  HA, quindi funziona anche da fuori casa (Nabu Casa, Tailscale).
- Dall'iPad sulla WiFi di casa: `http://<indirizzo di HA>:8088`, con il PIN.
