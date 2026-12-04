#!/usr/bin/env python3
"""Exercise the shipped CLI against a production image with no network."""

import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import time
from datetime import datetime, timedelta
from tempfile import TemporaryDirectory
from uuid import uuid4


ROOT = Path(__file__).resolve().parents[2]
CLI = [sys.executable, str(ROOT / "infra/go-ledger/ledger.py")]
DOCKER = ["/usr/bin/docker", "--host", "unix:///var/run/docker.sock"]


def docker(*args, data=None):
    return subprocess.run(DOCKER + list(args), input=data, check=True, stdout=subprocess.PIPE,
                          stderr=subprocess.PIPE, timeout=70).stdout.decode().strip()


def main(container, cwd):
    def psql(query):
        return docker("exec", "-i", "--user", "999:999", container, "/usr/bin/psql", "-XqAtw",
                      "-h", "/run/rizzforge-pg", "-U", "rizzforge", "-d", "rizzforge", "-v", "ON_ERROR_STOP=1",
                      data=query.encode())

    for _ in range(120):
        try:
            instance = psql("SELECT fingerprint FROM identity_installation;")
            psql("SELECT 1 FROM rf_pi_go_allowance;")
            if instance:
                break
        except subprocess.CalledProcessError:
            pass
        time.sleep(0.25)
    else:
        raise AssertionError("disposable production image not ready")
    psql(Path(__file__).with_name("seed.sql").read_text())
    db_query = """BEGIN READ ONLY; SET LOCAL rf.workspace='synthetic-w'; SET LOCAL rf.project='synthetic-p';
        SELECT md5(jsonb_agg(to_jsonb(a) ORDER BY turn_id)::text) FROM rf_pi_go_allowance a;
        SELECT md5(jsonb_agg(to_jsonb(t) ORDER BY id)::text) FROM rf_pi_chat_turn t; COMMIT;"""
    db_before = psql(db_query)
    audit_dir = Path(cwd, "journal")
    audit_dir.mkdir(mode=0o700)
    journal = audit_dir / "audit.jsonl"
    journal.touch(mode=0o600)
    evidence_path = Path(cwd, "evidence.json")
    evidence_path.touch(mode=0o600)

    def cli(operation, *flags, want=None, **scope):
        selectors = {"container": container, "instance": instance, "workspace": "synthetic-w", "project": "synthetic-p",
                     "audit-dir": str(audit_dir)}
        selectors.update(scope)
        command = CLI + [operation] + [v for k, value in selectors.items() for v in ("--" + k, value)] + list(flags)
        result = subprocess.run(command, capture_output=True, check=False, timeout=30,
                                env={**os.environ, "DOCKER_HOST": "tcp://127.0.0.1:1", "PGHOST": "bad.invalid"})
        for marker in (b"PROMPT_SENTINEL", b"SOURCE_SENTINEL", b"KEY_SENTINEL", b"SESSION_SENTINEL", b"a" * 64):
            assert marker not in result.stdout + result.stderr
        if want:
            assert result.returncode != 0 and not result.stdout and want in result.stderr, result.stderr
            return
        assert result.returncode == 0 and not result.stderr, result.stderr
        return json.loads(result.stdout)

    first = cli("report")
    assert journal.read_bytes() == b""
    assert first["scope"]["instanceFingerprint"] == instance
    grouped = first["byGrantModel"]
    assert [(g["grantId"], g["modelId"]) for g in grouped] == [(g, "deepseek-v4.1-flash") for g in ("g-one", "g-two")]
    total = first["total"]["app"]
    assert total["reserved"] == {"turns": 1, "inputTokens": 2048, "outputTokens": 512, "allowanceKnownTurns": 0,
                                 "knownUsedAllowanceUsd": None}
    assert total["settled"] == {"turns": 2, "inputTokens": 45, "outputTokens": 65, "allowanceKnownTurns": 1,
                                "knownUsedAllowanceUsd": "0.00000000000000000000101"}
    assert total["uncertain"] == {"turns": 4, "inputTokens": 8192, "outputTokens": 2048, "allowanceKnownTurns": 0,
                                  "knownUsedAllowanceUsd": None}
    assert grouped[0]["app"]["uncertain"]["turns"] == 3
    assert grouped[1]["app"]["settled"]["allowanceKnownTurns"] == 0
    assert cli("report", project="other-p")["byGrantModel"][0]["grantId"] == "other-project-grant"
    assert cli("report", workspace="other-w", project="foreign-p")["byGrantModel"][0]["grantId"] == "other-workspace-grant"
    assert cli("report", project="empty-p")["byGrantModel"] == []
    cli("report", workspace="other-w", want=b"scope-not-found")
    cli("report", instance="0" * 64, want=b"scope-not-found")
    cli("report", container=container[:12], want=b"invalid-scope")
    cli("report", project="x'KEY_SENTINEL", want=b"invalid-scope")
    cli("reconcile", "--automatic", want=b"invalid-arguments")
    cli("reconcile", want=b"manual-evidence-required")
    eligible, sibling, active, busy = first["uncertainTurns"]
    assert [r["eligibleForManualEvidence"] for r in (eligible, sibling, active, busy)] == [True, True, False, False]

    def digest(label):
        return hashlib.sha256(label.encode()).hexdigest()

    def evidence(row=eligible, suffix="1", **overrides):
        record = {**first["scope"], **{k: row[k] for k in ("turnId", "grantId", "providerId", "modelId", "profileId",
                  "profileRevision", "configRevision")},
                  "version": 1, "verification": "independent-provider-receipt", "verifierId": "fixture-reviewer",
                  "verifiedAt": first["snapshotAt"],
                  "providerEventAt": (datetime.fromisoformat(row["createdAt"]) + timedelta(seconds=10)).isoformat().replace("+00:00", "Z"),
                  "providerReceiptIdSha256": digest("provider:" + suffix), "evidenceSha256": digest("receipt:" + suffix),
                  "correlationSha256": digest("correlation:" + suffix), "inputTokens": 17, "outputTokens": 21,
                  "billingSource": "go-plus", "usedAllowanceUsd": "0.001", "balanceCostUsd": "0"}
        record.update(overrides)
        return record

    def reconcile(record, want=None, path=evidence_path):
        if record is not None:
            path.write_text(json.dumps(record))
        return cli("reconcile", "--evidence", str(path), "--confirm-independent-verification", want=want)

    reconcile(evidence(grantId="mismatched-grant"), b"not-matching-uncertain-turn")
    reconcile(evidence(profileRevision=2), b"not-matching-uncertain-turn")
    reconcile(evidence(projectId="other-p"), b"evidence-scope-mismatch")
    reconcile(evidence(providerEventAt="2000-01-01T00:00:00Z"), b"not-matching-uncertain-turn")
    reconcile(evidence(inputTokens=2049), b"invalid-evidence")
    assert eligible["appReservedOutputTokens"] == 512
    reconcile(evidence(outputTokens=513), b"not-matching-uncertain-turn")
    reconcile(evidence(balanceCostUsd="0.01"), b"invalid-evidence")
    reconcile(evidence(prompt="PROMPT_SENTINEL", key="KEY_SENTINEL", session="SESSION_SENTINEL"), b"invalid-evidence")
    reconcile(evidence(active), b"turn-still-active")
    reconcile(evidence(busy), b"turn-still-active")
    evidence_path.chmod(0o644)
    reconcile(evidence(), b"unsafe-local-file")
    evidence_path.chmod(0o600)
    assert journal.read_bytes() == b""
    assert reconcile(evidence())["status"] == "recorded-local-attribution"
    journal_before = journal.read_bytes()
    reconcile(evidence(suffix="different"), b"duplicate-evidence-or-turn")
    reconcile(evidence(sibling, "different", providerReceiptIdSha256=evidence()["providerReceiptIdSha256"]), b"duplicate-evidence-or-turn")
    reconcile(evidence(sibling, "different", evidenceSha256=evidence()["evidenceSha256"]), b"duplicate-evidence-or-turn")
    reconcile(evidence(sibling, "different", correlationSha256=evidence()["correlationSha256"]), b"duplicate-evidence-or-turn")
    after = cli("report")
    assert after["total"]["app"] == total
    assert after["total"]["manualAttribution"] == {"turns": 1, "inputTokens": 17, "outputTokens": 21,
                                                     "allowanceKnownTurns": 1, "knownUsedAllowanceUsd": "0.001"}
    assert after["uncertainTurns"][0]["manuallyAttributed"] is True
    assert after["total"]["unattributedUncertainTurns"] == 3
    assert journal.read_bytes() == journal_before
    assert psql(db_query) == db_before
    assert reconcile(evidence(sibling, "different"))["status"] == "recorded-local-attribution"
    assert journal.read_bytes().startswith(journal_before)
    with journal.open("ab") as file:
        file.write(b'{"partial":')
    cli("report", want=b"invalid-audit-journal")
    print("PASS: network-none Docker report, scoped aggregates, manual attribution, duplicate/mismatch refusal, unchanged DB")


if __name__ == "__main__":
    os.umask(0o077)
    image = docker("image", "inspect", "--format", "{{.Id}}", os.environ["RIZZFORGE_TEST_IMAGE"])
    name = "rizzforge-ledger-synthetic-" + uuid4().hex
    container = docker("run", "-d", "--pull", "never", "--network", "none", "--cap-drop", "ALL",
                       "--security-opt", "no-new-privileges", "--name", name, image)
    try:
        with TemporaryDirectory(dir=sys.argv[1] if len(sys.argv) > 1 else None) as tmp:
            main(container, tmp)
    finally:
        docker("rm", "-fv", container)
