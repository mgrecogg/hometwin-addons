# Add-on di HomeTwin per Home Assistant

[![Aggiungi il repository a Home Assistant](https://my.home-assistant.io/badges/supervisor_add_addon_repository.svg)](https://my.home-assistant.io/redirect/supervisor_add_addon_repository/?repository_url=https%3A%2F%2Fgithub.com%2Fmgrecogg%2Fhometwin-addons)

- **HomeTwin Web**: la casa di HomeTwin nel browser e sull'iPad, servita dal tuo
  Home Assistant. Di solito non serve aggiungerlo a mano: l'app HomeTwin lo
  installa da sola (Impostazioni → HomeTwin Web su Home Assistant).

## Nuova versione

1. `./sync.sh` (copia server e pagina da `hometwin-web`);
2. alza `version` in `hometwin_web/config.yaml` e scrivi il `CHANGELOG.md`;
3. commit e push su `main`: la GitHub Action costruisce l'immagine
   `ghcr.io/<owner>/hometwin-web:<versione>` per amd64, arm64 e armv7.

La prima volta, su GitHub → Packages → `hometwin-web` → Package settings,
imposta la visibilità su **Public**: Home Assistant scarica senza credenziali.
