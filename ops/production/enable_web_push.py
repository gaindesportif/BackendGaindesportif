#!/usr/bin/env python3
"""Configure the shared Web Push keys for the Gaindé Sportif backend."""

import fcntl
import json
import re
from pathlib import Path

from deploy import APPS, Dokploy, ReleaseError, execute


CONFIG_DIR = Path("/etc/gainde-release")
STATE_DIR = Path("/var/lib/gainde-release")
KEYS = ("MEDIA_PUSH_PUBLIC_KEY", "MEDIA_PUSH_PRIVATE_KEY", "MEDIA_PUSH_SUBJECT")


def configure(api, application_id, revision):
    _, service_name, _ = APPS["backend"]
    query = {"applicationId": application_id}
    application = api.call("application.one", query)
    if (
        application.get("appName") != service_name
        or application.get("customGitBranch") != f"deploy-{revision}"
        or application.get("autoDeploy") is not False
    ):
        raise ReleaseError("Attendre la publication automatique du Backend Gaindé Sportif.")
    if any(row.get("status") in {"queued", "running"} for row in api.records(application_id)):
        raise ReleaseError("Un déploiement Backend est en cours. Réessayer à la fin.")

    fields = {key: application[key] for key in ("env", "buildArgs", "buildSecrets", "createEnvFile")}
    environment = fields["env"]
    if not isinstance(environment, str) or not re.search(r"(?m)^DATABASE_URL[ \t]*=\S", environment):
        raise ReleaseError("L’environnement Backend existant n’a pas pu être lu dans Dokploy.")
    settings = re.findall(
        r"(?m)^[ \t]*(?:export[ \t]+)?(MEDIA_PUSH_(?:PUBLIC_KEY|PRIVATE_KEY|SUBJECT))[ \t]*=([^\n]*)",
        environment,
    )
    if settings:
        if (
            sorted(name for name, _ in settings) != sorted(KEYS)
            or any(not value.strip().strip("\"'") for _, value in settings)
        ):
            raise ReleaseError("Configuration Web Push partielle ou en double dans Dokploy.")
    else:
        containers = execute([
            "docker", "ps", "--filter",
            f"label=com.docker.swarm.service.name={service_name}", "--format", "{{.ID}}",
        ]).splitlines()
        if len(containers) != 1 or not re.fullmatch(r"[a-f0-9]{12,64}", containers[0]):
            raise ReleaseError("Le conteneur Backend Gaindé Sportif est introuvable.")
        generated = json.loads(execute([
            "docker", "exec", containers[0], "node", "-e",
            "process.stdout.write(JSON.stringify(require('web-push').generateVAPIDKeys()))",
        ]))
        values = (generated["publicKey"], generated["privateKey"], "mailto:support@gaindesportif.com")
        if not all(re.fullmatch(rf"[A-Za-z0-9_-]{{{size}}}", value)
                   for size, value in zip((87, 43), values[:2])):
            raise ReleaseError("La génération des clés Web Push a échoué.")
        prefix = environment if not environment or environment.endswith("\n") else environment + "\n"
        fields["env"] = prefix + "".join(f"{key}={value}\n" for key, value in zip(KEYS, values))
        api.call("application.saveEnvironment", data={**query, **fields})

    api.call("application.deploy", data={**query, "title": "Activation Web Push Gaindé Sportif"})


def main():
    try:
        with (STATE_DIR / "run.lock").open("a") as release_lock:
            fcntl.flock(release_lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            config = json.loads((CONFIG_DIR / "config.json").read_text())
            if config["dokploy_url"] != "http://127.0.0.1:3000":
                raise ReleaseError("L’adresse Dokploy locale est inattendue.")
            revision = (STATE_DIR / "backend").read_text().strip()
            if not re.fullmatch(r"[a-f0-9]{40}", revision):
                raise ReleaseError("La dernière publication Backend n’est pas confirmée.")
            api = Dokploy(config["dokploy_url"], (CONFIG_DIR / "dokploy-token").read_text().strip())
            configure(api, config["backend"], revision)
    except BlockingIOError:
        print("Une publication automatique est en cours. Réessayer dans une minute.")
        return 1
    except ReleaseError as error:
        print(error)
        return 1
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        print("Configuration Dokploy ou réponse locale inattendue.")
        return 1
    print("WEB_PUSH_GAINDE_DEPLOIEMENT_DEMANDE")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
