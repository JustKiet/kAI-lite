import json
import unittest

import verify


def synthetic():
    report = verify.template()
    for side in ("source", "target"):
        data = report[side]
        for db in data["databases"].values():
            db.update(tables=2, rows=7, extensions=["pg_trgm", "vector"], sha256="a"*64)
        for bucket in data["buckets"].values():
            bucket.update(objects=1, bytes=8, unresolved_keys=0, sha256="b"*64)
        data["redis"].update(volume_sha256="c"*64, aof_files=3)
    for queue in report["drain"].values():
        queue.update(pending=0, unacked=0, delayed=0, dead=2, preserved=2)
    report["checks"] = dict.fromkeys(report["checks"], True)
    return report


class Evidence(unittest.TestCase):
    def test_match(self):
        verify.verify(json.loads(json.dumps(synthetic()), object_pairs_hook=verify.unique))

    def test_incomplete(self):
        with self.assertRaises(ValueError):
            verify.verify(verify.template())
        with self.assertRaises(ValueError):
            json.loads('{"a":1,"a":2}', object_pairs_hook=verify.unique)

    def test_blockers(self):
        for path, value in [
            ("project", "main"),
            ("target.databases.kai_calendar.rows", 8),
            ("target.databases.kai_agent.tables", True),
            ("target.buckets.kai-knowledge.sha256", "d"*64),
            ("source.buckets.agent-skills.unresolved_keys", 1),
            ("target.redis.volume_sha256", "f"*64),
            ("source.redis.aof_files", 0),
            ("drain.llm.pending", 1),
            ("drain.checkpoint.unacked", 1),
            ("drain.ingestion.delayed", 1),
            ("drain.sandbox_cleanup.preserved", 1),
            ("checks.writers_fenced", 1),
            ("target.buckets.unexpected", {}),
        ]:
            with self.subTest(path=path), self.assertRaises(ValueError):
                report = synthetic()
                *parts, key = path.split(".")
                item = report
                for part in parts:
                    item = item[part]
                item[key] = value
                verify.verify(report)

    def test_missing_extensions_on_both_sides(self):
        for missing in ("vector", "pg_trgm"):
            report = synthetic()
            for side, db in (("source", "knowledge"), ("target", "kai_knowledge")):
                report[side]["databases"][db]["extensions"].remove(missing)
            with self.assertRaises(ValueError):
                verify.verify(report)
