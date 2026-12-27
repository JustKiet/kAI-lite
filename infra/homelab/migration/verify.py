"""Compare sanitized, independently collected migration evidence on stdin."""

import argparse
import json
import re
import sys

DATABASES = ("identity", "agent", "conversation", "chat", "calendar", "knowledge")
BUCKETS = ("agent-skills", "conversation-artifacts", "knowledge")
QUEUES = ("llm", "checkpoint", "ingestion", "sandbox_cleanup")


def template():
    def inventory(db):
        result = {"sha256": None}
        if db:
            result.update(tables=None, rows=None, extensions=None)
        else:
            result.update(objects=None, bytes=None, unresolved_keys=None)
        return result

    def side(db_prefix, bucket_prefix):
        return {
            "databases": {db_prefix + db: inventory(True) for db in DATABASES},
            "buckets": {bucket_prefix + b: inventory(False) for b in BUCKETS},
            "redis": {"volume_sha256": None, "aof_files": None},
        }

    return {
        "project": "kai-homelab",
        "source": side("", ""),
        "target": side("kai_", "kai-"),
        "drain": {
            name: dict.fromkeys(("pending", "unacked", "delayed", "dead", "preserved"))
            for name in QUEUES
        },
        "checks": dict.fromkeys((
            "restore_rehearsed", "writers_fenced", "drain_stable", "target_queues_empty",
            "db_scope_verified", "bucket_scope_verified", "signed_urls_verified",
            "redis_replay_verified", "rollback_copy_verified",
        )),
    }


def require(condition, path):
    if not condition:
        raise ValueError(path)


def validate(value, expected, path="report"):
    if isinstance(expected, dict):
        require(type(value) is dict and value.keys() == expected.keys(), path + " fields")
        for key, child in expected.items():
            validate(value[key], child, path + "." + key)
    elif expected is not None:
        require(value == expected, path)
    elif path.startswith("report.checks."):
        require(value is True, path)
    elif path.endswith("sha256"):
        require(type(value) is str and re.fullmatch("[0-9a-f]{64}", value), path)
    elif path.endswith(".extensions"):
        require(type(value) is list and all(type(x) is str and x.strip() for x in value)
                and value == sorted(set(value)), path)
    else:
        require(type(value) is int and value >= 0, path)
        if path.endswith((".tables", ".aof_files")):
            require(value > 0, path)
        if path.endswith((".unresolved_keys", ".pending", ".unacked", ".delayed")):
            require(value == 0, path)


def verify(report):
    validate(report, template())
    source, target = report["source"], report["target"]
    extensions = source["databases"]["knowledge"]["extensions"]
    require({"vector", "pg_trgm"}.issubset(extensions), "knowledge extensions")
    for group, prefix in (("databases", "kai_"), ("buckets", "kai-")):
        for name, original in source[group].items():
            restored = target[group][prefix + name]
            for field in original:
                require(original[field] == restored[field], name + "." + field + " mismatch")
    require(source["redis"] == target["redis"], "Redis cold copy mismatch")
    for name, queue in report["drain"].items():
        require(queue["dead"] == queue["preserved"], name + " dead letters")


def unique(pairs):
    obj = dict(pairs)
    require(len(obj) == len(pairs), "duplicate JSON field")
    return obj


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--template", action="store_true")
    if parser.parse_args().template:
        print(json.dumps(template(), indent=2))
        return 0
    try:
        verify(json.load(sys.stdin, object_pairs_hook=unique))
    except (json.JSONDecodeError, UnicodeError, RecursionError):
        print("STOP: malformed report", file=sys.stderr)
        return 1
    except ValueError as error:
        print("STOP:", error, file=sys.stderr)
        return 1
    print("Offline evidence matches. Operator review still required.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
