"""Transfer deployment files and run Ansible on the selected SSM instance."""

import base64
import json
import os
from pathlib import Path
import re
import shlex
import subprocess
import time


def aws(*args):
    return subprocess.check_output(
        ["aws", *args, "--output", "json", "--no-cli-pager"], text=True
    )


def require(name, pattern):
    value = os.environ.get(name, "")
    if not re.fullmatch(pattern, value):
        raise SystemExit(f"Invalid or missing {name}")
    return value


def latest_digest(repository):
    images = json.loads(aws("ecr", "describe-images", "--repository-name", repository))["imageDetails"]
    tagged = [
        image for image in images
        if any(re.fullmatch(r"[a-f0-9]{40}", tag) for tag in image.get("imageTags", []))
    ]
    if not tagged:
        raise SystemExit(f"No published commit image found in {repository}")
    return max(tagged, key=lambda image: image["imagePushedAt"])["imageDigest"]


def main():
    region = require("AWS_REGION", r"[a-z]{2}(?:-[a-z]+)+-\d")
    instance = require("INSTANCE_ID", r"i-[a-f0-9]{17}")
    prefix = require("PARAMETER_PREFIX", r"/hms/[A-Za-z0-9-]+/production")
    account = json.loads(aws("sts", "get-caller-identity"))["Account"]
    registry = f"{account}.dkr.ecr.{region}.amazonaws.com"
    release = {"aws_region": region, "registry": registry, "parameter_prefix": prefix}
    release_mode = require("RELEASE_MODE", r"manual|automatic")
    for app in ("frontend", "backend"):
        repository = require(f"{app.upper()}_REPOSITORY", r"[a-z0-9][a-z0-9._/-]+")
        if release_mode == "automatic":
            digest = latest_digest(repository)
        else:
            digest = require(f"{app.upper()}_DIGEST", r"sha256:[a-f0-9]{64}")
        release[f"{app}_image"] = f"{registry}/{repository}@{digest}"
        print(f"Selected {app} image {release[f'{app}_image']}", flush=True)

    commands = [
        "set -eu",
        "umask 077",
        'workdir="$(mktemp -d)"',
        """trap 'rm -rf "$workdir"' EXIT""",
        'cd "$workdir"',
        'exec 9>/run/lock/hms-deploy.lock',
        'flock -w 60 9',
        'command -v ansible-playbook >/dev/null || dnf install -y ansible-core',
    ]
    directory = Path(__file__).resolve().parent
    for name in ("deploy.yaml", "compose.production.yaml", "nginx.conf.j2", "mongo-init.js"):
        encoded = base64.b64encode((directory / name).read_bytes()).decode("ascii")
        commands.append(f"printf %s {shlex.quote(encoded)} | base64 -d > {name}")
    commands.append(f"printf %s {shlex.quote(json.dumps(release))} > release.json")
    commands.append("ansible-playbook -i localhost, deploy.yaml --extra-vars @release.json")
    parameters = json.dumps({"commands": ["\n".join(commands)], "executionTimeout": ["900"]})
    command = json.loads(aws(
        "ssm", "send-command", "--instance-ids", instance,
        "--document-name", "AWS-RunShellScript", "--parameters", parameters,
        "--timeout-seconds", "120",
    ))["Command"]["CommandId"]
    print(f"SSM command {command} on {instance}", flush=True)

    for attempt in range(120):
        try:
            result = json.loads(aws(
                "ssm", "get-command-invocation", "--command-id", command,
                "--instance-id", instance,
            ))
        except subprocess.CalledProcessError:
            if attempt < 6:
                time.sleep(10)
                continue
            raise
        status = result["Status"]
        if status == "Success":
            print("Ansible deployment and HTTP smoke check passed.")
            return
        if status not in {"Pending", "InProgress", "Delayed"}:
            raise SystemExit(f"Deployment {status}. Inspect SSM command {command} in AWS.")
        time.sleep(10)
    raise SystemExit(f"Timed out waiting for SSM command {command}.")


if __name__ == "__main__":
    main()
