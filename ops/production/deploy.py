#!/usr/bin/env python3
"""Deploy tested main revisions in dependency order through Dokploy."""
import argparse
import json
import os
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

APPS = {
    "backend": ("BackendGaindesportif", "gaindesportif-backend-goa1gt",
                "http://gaindesportif-backend-goa1gt:4000/api/v1/health/ready"),
    "frontend": ("FrontendGaindesportif", "gaindesportif-frontend-bagzkj",
                 "https://gaindesportif.com/api/catalogue"),
}
NETWORK = "dokploy-network"


class ReleaseError(Exception):
    pass


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *_args, **_kwargs):
        return None


def execute(args, timeout=40, env=None):
    try:
        return subprocess.run(args, env=env, text=True, capture_output=True, check=True,
                              timeout=timeout).stdout.strip()
    except (subprocess.SubprocessError, OSError):
        raise ReleaseError(f"Échec de {' '.join(args[:2])}.") from None


def main_revision(repo):
    head = execute(["git", "ls-remote", repo, "refs/heads/main"]).split()
    if len(head) != 2 or not re.fullmatch(r"[a-f0-9]{40}", head[0]):
        raise ReleaseError("La branche main est introuvable.")
    revision = head[0]
    tag = f"refs/tags/deploy-{revision}"
    return revision if execute(["git", "ls-remote", repo, tag]).split() == [revision, tag] else None


def passed_ci(repository, revision):
    query = urlencode({"head_sha": revision, "branch": "main", "event": "push", "status": "success"})
    url = f"https://api.github.com/repos/gaindesportif/{repository}/actions/workflows/ci.yml/runs?{query}"
    request = Request(url, headers={"accept": "application/vnd.github+json", "user-agent": "gainde-release"})
    try:
        with build_opener(NoRedirect()).open(request, timeout=15) as response:
            runs = json.load(response)["workflow_runs"]
    except (OSError, ValueError, KeyError):
        raise ReleaseError("Impossible de vérifier la CI GitHub.") from None
    return any(run["head_sha"] == revision and run["head_branch"] == "main"
               and run["event"] == "push" and run["conclusion"] == "success" for run in runs)


class Dokploy:
    def __init__(self, url, key):
        parsed = urlsplit(url)
        if (parsed.scheme, parsed.hostname, parsed.path) != ("http", "127.0.0.1", "") or parsed.username or parsed.query or parsed.fragment:
            raise ReleaseError("L’API Dokploy doit être sur 127.0.0.1.")
        self.url = url
        self.key = key
        self.client = build_opener(NoRedirect())

    def call(self, route, query=None, data=None):
        url = self.url + "/api/" + route
        if query:
            url += "?" + urlencode(query)
        payload = None if data is None else json.dumps(data).encode()
        headers = {"x-api-key": self.key, "content-type": "application/json"}
        try:
            with self.client.open(Request(url, data=payload, headers=headers), timeout=15) as response:
                body = response.read()
                return json.loads(body) if body else None
        except HTTPError as error:
            raise ReleaseError(f"Dokploy {route} a répondu HTTP {error.code}.") from None
        except (OSError, ValueError):
            raise ReleaseError(f"Réponse Dokploy invalide pour {route}.") from None

    def records(self, app):
        rows = self.call("deployment.all", {"applicationId": app})
        if not isinstance(rows, list):
            raise ReleaseError("Historique Dokploy inattendu.")
        return rows

    def deploy(self, app, repo, revision, retry):
        title = f"Gainde {revision}"
        def matches(row):
            # Dokploy 0.29.8 replaces the queued title with Git metadata after the build.
            return row.get("title") == title or row.get("description") == f"Commit: {revision}"

        records = self.records(app)
        current = next((row for row in records if matches(row)), {})
        failed = current.get("status") == "error"
        if failed and not retry:
            raise ReleaseError(f"Dokploy a échoué pour {revision[:12]}. Consulter son journal.")
        if not current or failed:
            if any(row.get("status") in {"queued", "running"} for row in records):
                raise ReleaseError("Un déploiement Dokploy est déjà en cours.")
            self.call("application.saveGitProvider", data={
                "applicationId": app, "customGitUrl": repo, "customGitBranch": f"deploy-{revision}",
                "customGitBuildPath": "/", "watchPaths": [], "enableSubmodules": False,
            })
            self.call("application.deploy", data={"applicationId": app, "title": title})
        ignored = current.get("deploymentId") if failed else None
        deadline = time.monotonic() + 1200
        while time.monotonic() < deadline:
            result = next((row.get("status") for row in self.records(app)
                           if matches(row) and (ignored is None or row.get("deploymentId") != ignored)), None)
            if result == "done":
                return
            if result == "error":
                raise ReleaseError(f"Le déploiement Dokploy a échoué pour {revision[:12]}.")
            time.sleep(5)
        raise ReleaseError("Délai de déploiement Dokploy dépassé.")


def migrate(repo, revision, credential, backup_project):
    image = "gainde-infra-migration:validated"
    with tempfile.TemporaryDirectory(prefix="gainde-migration-") as source:
        execute(["git", "clone", "--quiet", "--depth", "1", "--branch", f"deploy-{revision}", repo, source], timeout=90)
        if execute(["git", "-C", source, "rev-parse", "HEAD"]) != revision:
            raise ReleaseError("Le tag backend et le commit vérifié diffèrent.")
        execute(["docker", "build", "--target", "migration", "--tag", image, source], timeout=720)
    command = ["docker", "run", "--rm", "--network", NETWORK, "-e", "GAINDE_MIGRATION_URL", image]
    env = {**os.environ, "GAINDE_MIGRATION_URL": credential}
    status = execute([*command, "status"], timeout=90, env=env)
    if status == "MIGRATIONS_PENDING":
        containers = execute(["docker", "ps", "--filter", f"label=com.docker.compose.project={backup_project}",
                              "--filter", "label=com.docker.compose.service=sauvegardes", "--format", "{{.ID}}"]).splitlines()
        if len(containers) != 1 or not re.fullmatch(r"[a-f0-9]{12,64}", containers[0]):
            raise ReleaseError("Le conteneur de sauvegarde Gaindé est introuvable.")
        result = execute(["docker", "exec", containers[0], "timeout", "-k", "10s", "30m",
                          "/usr/local/bin/gainde-backup", "once"], timeout=1815)
        if not re.search(r"(?m)^\S+ BACKUP_OK ", result):
            raise ReleaseError("La sauvegarde B2 n’a pas été confirmée.")
        print("Sauvegarde B2 vérifiée.", flush=True)
        status = execute([*command, "apply"], timeout=330, env=env)
    if status != "MIGRATIONS_OK":
        raise ReleaseError("La vérification Prisma a échoué.")
    print("Schéma Prisma vérifié.", flush=True)


def ready(url, backend):
    check = """
    fetch(process.argv[1], {redirect:'error', signal:AbortSignal.timeout(5000)})
      .then(async r => {
        const body = await r.json();
        if (!r.ok || (process.argv[2] === 'backend' && body.status !== 'ready')) process.exitCode=1;
      }).catch(() => { process.exitCode=1; });
    """
    for _ in range(24):
        try:
            execute(["docker", "run", "--rm", "--network", NETWORK, "node:22-alpine", "node", "-e", check,
                     url, "backend" if backend else "frontend"], timeout=15)
            return
        except ReleaseError:
            time.sleep(5)
    raise ReleaseError("Le contrôle de santé a échoué.")


def release(args):
    state = Path(args.state)
    config = json.loads(Path(args.config).read_text())
    creds = Path(os.environ["CREDENTIALS_DIRECTORY"])
    api = Dokploy(config["dokploy_url"], (creds / "dokploy-token").read_text().strip())
    repos = {app: f"https://github.com/gaindesportif/{details[0]}.git" for app, details in APPS.items()}
    for app, (_, name, _) in APPS.items():
        details = api.call("application.one", {"applicationId": config[app]})
        if not isinstance(details, dict) or details.get("appName") != name:
            raise ReleaseError("Identifiant de service Dokploy inattendu.")
        if details.get("autoDeploy") is not False:
            raise ReleaseError(f"Désactiver d’abord Auto Deploy pour {app}.")
    revisions = {app: main_revision(repo) for app, repo in repos.items()}
    if args.check:
        print("Configuration Dokploy vérifiée." if None not in revisions.values()
              else "Configuration Dokploy vérifiée. En attente des tags CI.")
        return
    if None in revisions.values():
        return
    changes = [(app, revision) for app, revision in revisions.items()
               if not (state / app).exists() or (state / app).read_text().strip() != revision]
    if not all(passed_ci(APPS[app][0], revision) for app, revision in changes):
        return
    for app, revision in changes:
        done = state / app
        print(f"Préparation {app} {revision[:12]}.", flush=True)
        if app == "backend":
            migrate(repos[app], revision, (creds / "migration-url").read_text().strip(), config["backup_project"])
        else:
            ready(APPS["backend"][2], backend=True)
        api.deploy(config[app], repos[app], revision, args.retry_failed)
        ready(APPS[app][2], backend=app == "backend")
        temporary = done.with_suffix(".tmp")
        temporary.write_text(revision + "\n")
        temporary.replace(done)
        print(f"Déploiement {app} {revision[:12]} vérifié.", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", default="/etc/gainde-release/config.json")
    parser.add_argument("--state", default="/var/lib/gainde-release")
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--retry-failed", action="store_true")
    try:
        release(parser.parse_args())
    except ReleaseError as error:
        print(error, file=sys.stderr)
        return 1
    except (OSError, ValueError, KeyError):
        print("Configuration ou état Gaindé inaccessible.", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
