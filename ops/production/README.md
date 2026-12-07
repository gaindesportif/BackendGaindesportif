# Mise en service unique sur le VPS Gaindé Sportif

Les deux CI créent un tag `deploy-<SHA>` après la réussite de tous les tests d’un push sur `main`. Le timer du VPS ne retient que les branches principales dont le tag correspond exactement au commit courant et dont le contrôle GitHub Actions est réussi. Dokploy construit depuis ce tag. Pour les changements qui touchent les deux dépôts, pousser le backend en premier. Réserver ces tags aux workflows de `main` et limiter l’écriture des dépôts aux personnes autorisées à publier.

1. Dans Dokploy, désactiver **Auto Deploy** sur le Backend et le Frontend Gaindé Sportif. Le timer remplace les déclenchements individuels. Relever les identifiants de ces deux applications dans l’URL de leur écran et créer une clé API Dokploy avec accès aux deux services. Vérifier le nom Compose du service de sauvegarde si celui-ci a été renommé.
2. Copier ce dossier sur le VPS et lancer `sudo bash install.sh` dans sa console SSH ou Hostinger. Saisir la clé et le mot de passe PostgreSQL de `gainde_owner` dans cette console. Les deux entrées sont masquées. Les identifiants privés restent sous `/etc/gainde-release`, accessible uniquement à root.
3. L’installation vérifie les deux services avec l’API Dokploy locale et active le timer. Suivre le premier passage avec `sudo journalctl -u gainde-release.service -f`. Quand les deux commits de `main` sont validés, le script sauvegarde sur B2 si nécessaire, lance Prisma dans un conteneur éphémère avec le rôle de migration, puis déploie Backend, contrôle sa santé, déploie Frontend et vérifie le catalogue HTTPS.

Les services en cours gardent leurs identifiants et leurs paramètres d’environnement. Le rôle PostgreSQL de l’API garde ses droits applicatifs. L’adresse de l’API Dokploy utilisée par le timer reste locale au VPS. Un échec de sauvegarde, de migration ou de santé bloque l’étape suivante. Aucun changement de domaine ou de paiement n’est nécessaire.

- Arrêt de l’automatisation avec `sudo systemctl disable --now gainde-release.timer`.
- Après diagnostic d’un échec Dokploy, on peut rejouer le même commit. Arrêter le timer, vérifier que le service est inactif, puis lancer `sudo env CREDENTIALS_DIRECTORY=/etc/gainde-release GIT_TERMINAL_PROMPT=0 flock -n /var/lib/gainde-release/run.lock /usr/bin/python3 /opt/gainde-release/deploy.py --retry-failed` et rallumer le timer.
- Pour corriger les paramètres d’installation, éditer les fichiers sous `/etc/gainde-release` en privé puis relancer l’installation. Les mises à jour de l’outil d’exploitation utilisent la même installation.
