#!/bin/bash
set -euo pipefail
umask 077
test "$(id -u)" = 0 || { echo "À lancer depuis la console du VPS avec sudo."; exit 1; }
cd -- "$(dirname -- "$0")"
install -d -m 0755 /opt/gainde-release
install -d -m 0700 /etc/gainde-release /var/lib/gainde-release
# Reinstalling updates the program and units without silently replacing credentials.
if [ ! -s /etc/gainde-release/config.json ]; then
  python3 - <<'PY'
import getpass
import json
from pathlib import Path
from urllib.parse import quote

tty = open('/dev/tty')

def prompt(message):
    print(message, end='', flush=True)
    return tty.readline().strip()

directory = Path('/etc/gainde-release')
config = {
    'dokploy_url': 'http://127.0.0.1:3000',
    'backend': prompt('Identifiant Dokploy du service Backend : ').strip(),
    'frontend': prompt('Identifiant Dokploy du service Frontend : ').strip(),
    'backup_project': prompt('Nom Compose du service de sauvegarde [gaindesportif-backups-20q1mf] : ').strip()
        or 'gaindesportif-backups-20q1mf',
}
token = getpass.getpass('Clé API Dokploy : ').strip()
password = getpass.getpass('Mot de passe PostgreSQL de gainde_owner : ')
if not all(config.values()) or not token or not password:
    raise SystemExit('Configuration incomplète.')
(directory / 'dokploy-token').write_text(token + '\n')
(directory / 'migration-url').write_text(
    f'postgresql://gainde_owner:{quote(password, safe="")}@gaindesportif-postgres-uxa2ed:5432/gaindesportif\n'
)
(directory / 'config.json').write_text(json.dumps(config) + '\n')
PY
fi
install -m 0755 deploy.py /opt/gainde-release/
install -m 0644 gainde-release.service gainde-release.timer /etc/systemd/system/
systemctl daemon-reload
CREDENTIALS_DIRECTORY=/etc/gainde-release GIT_TERMINAL_PROMPT=0 /usr/bin/python3 /opt/gainde-release/deploy.py --check
systemctl enable --now gainde-release.timer
