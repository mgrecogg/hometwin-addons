#!/bin/sh
# Copia nell'add-on il server e la pagina da ../hometwin-web (la fonte vera),
# prima di ogni commit di una nuova versione.
set -e
HERE="$(cd "$(dirname "$0")" && pwd)"
SRC="$HERE/../hometwin-web"
rm -rf "$HERE/hometwin_web/static"
cp "$SRC/server.py" "$HERE/hometwin_web/server.py"
cp -R "$SRC/static" "$HERE/hometwin_web/static"
echo "Sincronizzato. Ricordati di alzare 'version' in hometwin_web/config.yaml e in CHANGELOG.md."
