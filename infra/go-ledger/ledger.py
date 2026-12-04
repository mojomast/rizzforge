#!/usr/bin/env python3
"""Local Docker operator reports and manual attribution; no provider client."""

import argparse
from datetime import datetime, timezone
from decimal import Decimal, localcontext
import fcntl
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys


ID = r"[A-Za-z0-9][A-Za-z0-9_-]{0,95}"
HASH = r"[0-9a-f]{64}"
TURN = r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
PHASES = ("reserved", "settled", "uncertain")
SCOPE = ("instanceFingerprint", "workspaceId", "projectId")
BINDING = ("turnId", "grantId", "providerId", "modelId", "profileId", "profileRevision", "configRevision")
RECEIPT = (*SCOPE, *BINDING, "version", "verification", "verifierId", "verifiedAt", "providerEventAt",
           "providerReceiptIdSha256", "evidenceSha256", "correlationSha256", "inputTokens", "outputTokens",
           "billingSource", "usedAllowanceUsd", "balanceCostUsd")
DOCKER = ["/usr/bin/docker", "--host", "unix:///var/run/docker.sock"]
MAX_JOURNAL = 32 * 1024 * 1024


class Refusal(Exception):
    pass


def require(condition, code):
    if not condition:
        raise Refusal(code)


def matches(pattern, value):
    return isinstance(value, str) and re.fullmatch(pattern, value) is not None


def integer(value, upper):
    return type(value) is int and 1 <= value <= upper


def timestamp(value, code):
    require(matches(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?Z", value), code)
    try:
        return datetime.fromisoformat(value[:-1] + "+00:00")
    except ValueError:
        raise Refusal(code) from None


def allowance(value, code):
    require(matches(r"(?:0|1)(?:\.[0-9]{1,340})?", value) and 0 < Decimal(value) <= 1, code)
    return Decimal(value)


def binding_valid(record):
    return (matches(TURN, record["turnId"]) and matches(ID, record["grantId"]) and
            matches(ID, record["profileId"]) and record["providerId"] == "opencode-go" and
            matches(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,95}", record["modelId"]) and
            all(integer(record[key], 2**53 - 1) for key in ("profileRevision", "configRevision")))


def usage_valid(record):
    # Historical PR15 reports may still contain the retired 64k limit.
    # Attribution additionally checks the actual app bound for its linked turn.
    return integer(record["inputTokens"], 2048) and integer(record["outputTokens"], 64000)


def parse(data, code):
    def object_pairs(pairs):
        result = dict(pairs)
        require(len(result) == len(pairs), code)
        return result

    try:
        return json.loads(data.decode("utf-8"), object_pairs_hook=object_pairs)
    except (ValueError, UnicodeError, RecursionError):
        raise Refusal(code) from None


def payload_valid(record, code):
    require(isinstance(record, dict) and set(record) == set(RECEIPT), code)
    require(type(record["version"]) is int and record["version"] == 1 and
            record["verification"] == "independent-provider-receipt" and
            matches(HASH, record["instanceFingerprint"]) and
            all(matches(ID, record[k]) for k in ("workspaceId", "projectId", "verifierId")) and
            all(matches(HASH, record[k]) for k in ("providerReceiptIdSha256", "evidenceSha256", "correlationSha256")) and
            binding_valid(record) and usage_valid(record) and record["billingSource"] in ("go", "go-plus") and
            record["balanceCostUsd"] == "0", code)
    allowance(record["usedAllowanceUsd"], code)
    require(timestamp(record["providerEventAt"], code) <= timestamp(record["verifiedAt"], code), code)


def private_file(fd):
    info = os.fstat(fd)
    require(stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid() and
            stat.S_IMODE(info.st_mode) == 0o600 and info.st_nlink == 1, "unsafe-local-file")
    return info


def read_limited(file, limit):
    require(private_file(file.fileno()).st_size <= limit, "local-file-too-large")
    data = file.read(limit + 1)
    require(len(data) <= limit, "local-file-too-large")
    return data


def snapshot(container, scope):
    cmd = DOCKER + ["exec", "-i", "--user", "999:999", container, "/usr/bin/env", "-i",
                    "LC_ALL=C", "/usr/bin/psql", "-XqAtw", "-h", "/run/rizzforge-pg", "-p", "5432",
                    "-U", "rizzforge", "-d", "rizzforge", "-v", "ON_ERROR_STOP=1",
                    "-v", "instance=" + scope["instanceFingerprint"], "-v", "workspace=" + scope["workspaceId"],
                    "-v", "project=" + scope["projectId"]]
    try:
        proc = subprocess.run(cmd, input=Path(__file__).with_name("snapshot.sql").read_bytes(),
                              stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=25, check=False,
                              env={"PATH": "/usr/bin:/bin", "HOME": "/nonexistent", "DOCKER_CONFIG": "/nonexistent"})
    except (OSError, subprocess.TimeoutExpired):
        raise Refusal("local-snapshot-unavailable") from None
    require(proc.returncode == 0, "local-snapshot-unavailable")
    data = parse(proc.stdout, "unsupported-snapshot")
    require(data["scopeMatched"] is True, "scope-not-found")
    timestamp(data["snapshotAt"], "unsupported-snapshot")
    for row in data["turns"]:
        require(binding_valid(row) and usage_valid(row) and row["phase"] in PHASES, "unsupported-snapshot")
        timestamp(row["createdAt"], "unsupported-snapshot")
        if row["phase"] == "uncertain":
            timestamp(row["busyUntil"], "unsupported-snapshot")
        if row["billingSource"] is not None or row["usedAllowanceUsd"] is not None:
            require(row["phase"] == "settled" and row["billingSource"] in ("go", "go-plus"), "unsupported-snapshot")
            allowance(row["usedAllowanceUsd"], "unsupported-snapshot")
    return data


def totals(rows):
    amounts = [allowance(row["usedAllowanceUsd"], "unsupported-usage") for row in rows
               if row["usedAllowanceUsd"] is not None]
    with localcontext() as ctx:
        ctx.prec = 400  # exact for bounded usage scale and practical dataset sizes
        return {"turns": len(rows), "inputTokens": sum(row["inputTokens"] for row in rows),
                "outputTokens": sum(row["outputTokens"] for row in rows), "allowanceKnownTurns": len(amounts),
                "knownUsedAllowanceUsd": format(sum(amounts), "f") if amounts else None}


def key(record, fields):
    return tuple(record[name] for name in fields)


def audit_keys(evidence):
    return (("turn", *key(evidence, (*SCOPE, "turnId"))),
            ("receipt", evidence["providerId"], evidence["providerReceiptIdSha256"]),
            ("artifact", evidence["evidenceSha256"]), ("correlation", evidence["correlationSha256"]))


def load_audit(file, scope):
    data = read_limited(file, MAX_JOURNAL)
    require(not data or data.endswith(b"\n"), "invalid-audit-journal")
    seen, scoped = set(), {}
    for line in data.splitlines():
        item = parse(line, "invalid-audit-journal")
        require(isinstance(item, dict) and set(item) == {"recordedAt", "evidence"}, "invalid-audit-journal")
        evidence = item["evidence"]
        payload_valid(evidence, "invalid-audit-journal")
        require(timestamp(item["recordedAt"], "invalid-audit-journal") >=
                timestamp(evidence["verifiedAt"], "invalid-audit-journal"), "invalid-audit-journal")
        keys = audit_keys(evidence)
        require(seen.isdisjoint(keys), "invalid-audit-journal")
        seen.update(keys)
        if key(evidence, SCOPE) == key(scope, SCOPE):
            scoped[evidence["turnId"]] = evidence
    return seen, scoped


def evidence_matches(row, evidence):
    if row is None or row["phase"] != "uncertain" or key(row, BINDING) != key(evidence, BINDING):
        return False
    if evidence["outputTokens"] > row["outputTokens"] or evidence["inputTokens"] > row["inputTokens"]:
        return False
    event = timestamp(evidence["providerEventAt"], "invalid-evidence")
    return (timestamp(row["createdAt"], "unsupported-snapshot") <= event <=
            timestamp(row["busyUntil"], "unsupported-snapshot"))


def report(scope, data, reconciled):
    rows = data["turns"]
    grouped = {}
    for row in rows:
        grouped.setdefault(key(row, ("grantId", "providerId", "modelId")), []).append(row)

    def summarize(group):
        attributed = [reconciled[r["turnId"]] for r in group if r["turnId"] in reconciled]
        app = {phase: totals([r for r in group if r["phase"] == phase]) for phase in PHASES}
        return {"app": app, "manualAttribution": totals(attributed),
                "unattributedUncertainTurns": app["uncertain"]["turns"] - len(attributed)}

    return {"version": 1, "scope": scope, "snapshotAt": data["snapshotAt"], "total": summarize(rows),
            "accounting": {"reservedAndUncertain": "app token bounds, not broker grant reservations",
                           "settled": "app recorded usage; billing may be absent on historical rows"},
            "byGrantModel": [{"grantId": g, "providerId": p, "modelId": m, **summarize(group)}
                             for (g, p, m), group in sorted(grouped.items())],
            "uncertainTurns": [{**{k: r[k] for k in (*BINDING, "createdAt", "busyUntil", "eligibleForManualEvidence")},
                                "appReservedOutputTokens": r["outputTokens"],
                                "manuallyAttributed": r["turnId"] in reconciled}
                               for r in rows if r["phase"] == "uncertain"]}


def reconcile(args, scope, snapshot_data, rows, file, seen):
    with os.fdopen(os.open(args.evidence, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as receipt:
        evidence = parse(read_limited(receipt, 8192), "invalid-evidence")
    payload_valid(evidence, "invalid-evidence")
    require(key(evidence, SCOPE) == key(scope, SCOPE), "evidence-scope-mismatch")
    require(seen.isdisjoint(audit_keys(evidence)), "duplicate-evidence-or-turn")
    row = rows.get(evidence["turnId"])
    require(evidence_matches(row, evidence), "not-matching-uncertain-turn")
    require(row["eligibleForManualEvidence"] is True, "turn-still-active")
    require(timestamp(evidence["verifiedAt"], "invalid-evidence") <=
            timestamp(snapshot_data["snapshotAt"], "unsupported-snapshot"), "verification-in-future")
    item = {"recordedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"), "evidence": evidence}
    require(timestamp(item["recordedAt"], "invalid-local-clock") >=
            timestamp(evidence["verifiedAt"], "invalid-evidence"), "invalid-local-clock")
    payload = json.dumps(item, sort_keys=True, separators=(",", ":")).encode("ascii") + b"\n"
    require(private_file(file.fileno()).st_size + len(payload) <= MAX_JOURNAL, "local-file-too-large")
    require(os.write(file.fileno(), payload) == len(payload), "audit-write-uncertain")
    os.fsync(file.fileno())
    return {"version": 1, "scope": scope, "turnId": evidence["turnId"], "status": "recorded-local-attribution"}


class Parser(argparse.ArgumentParser):
    def error(self, _message):
        raise Refusal("invalid-arguments; see --help")


def run():
    parser = Parser(description=__doc__, allow_abbrev=False)
    parser.add_argument("operation", choices=("report", "reconcile"))
    parser.add_argument("--container", required=True, help="full lowercase Docker container ID")
    parser.add_argument("--instance", required=True, help="expected installation fingerprint")
    parser.add_argument("--workspace", required=True)
    parser.add_argument("--project", required=True)
    parser.add_argument("--audit-dir", required=True, help="canonical private journal directory")
    parser.add_argument("--evidence", help="private normalized verification manifest (reconcile only)")
    parser.add_argument("--confirm-independent-verification", action="store_true")
    args = parser.parse_args()
    require(matches(HASH, args.container) and matches(HASH, args.instance) and
            matches(ID, args.workspace) and matches(ID, args.project), "invalid-scope")
    writing = args.operation == "reconcile"
    require(bool(args.evidence) == writing and args.confirm_independent_verification == writing,
            "manual-evidence-required" if writing else "evidence-not-accepted-for-report")
    scope = dict(zip(SCOPE, (args.instance, args.workspace, args.project)))
    directory = os.open(args.audit_dir, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        info = os.fstat(directory)
        require(info.st_uid == os.geteuid() and stat.S_IMODE(info.st_mode) == 0o700, "unsafe-audit-directory")
        fcntl.flock(directory, (fcntl.LOCK_EX if writing else fcntl.LOCK_SH) | fcntl.LOCK_NB)
        flags = os.O_RDWR | os.O_APPEND if writing else os.O_RDONLY
        fd = os.open("audit.jsonl", flags | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
        with os.fdopen(fd, "rb") as file:
            seen, reconciled = load_audit(file, scope)
            data = snapshot(args.container, scope)
            rows = {row["turnId"]: row for row in data["turns"]}
            for turn, evidence in reconciled.items():
                row = rows.get(turn)
                require(evidence_matches(row, evidence) and row["eligibleForManualEvidence"] is True,
                        "audit-history-mismatch")
            result = reconcile(args, scope, data, rows, file, seen) if writing else report(scope, data, reconciled)
    finally:
        os.close(directory)
    print(json.dumps(result, sort_keys=True, indent=2))


if __name__ == "__main__":
    try:
        run()
    except Refusal as failure:
        sys.exit(f"go-ledger: {failure}")
    except (KeyError, TypeError, ValueError, OSError):
        sys.exit("go-ledger: local operation failed (check scope, file permissions, and concurrent use)")
