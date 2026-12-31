"""No API calls. Exercise the same decision function used on push."""
import runpy
import unittest
from pathlib import Path
from subprocess import TimeoutExpired

decide = runpy.run_path(str(Path(__file__).with_name("reuse_ci.py")))["decide"]
REPO = "example/demo"
BASE, HEAD, TESTED, MERGE, TREE = [c * 40 for c in "abcde"]


class ReuseTests(unittest.TestCase):
    def setUp(self):
        self.event = dict(ref="refs/heads/main", before=BASE, after=MERGE, forced=False)
        self.merge = dict(sha=MERGE, parents=[dict(sha=BASE), dict(sha=HEAD)], tree=dict(sha=TREE))
        self.tested = dict(self.merge, sha=TESTED, tree=dict(sha=TREE))
        self.pr = dict(number=42, merged_at="today", merge_commit_sha=MERGE,
                       base=dict(ref="main", repo=dict(full_name=REPO)),
                       head=dict(sha=HEAD, repo=dict(full_name=REPO)))
        self.runs = [
            dict(id=i, name=name, head_sha=HEAD, head_repository=dict(full_name=REPO),
                 path=f".github/workflows/{name}.yml", display_title=title,
                 event=event, status="completed", conclusion="success")
            for i, (name, title, event) in enumerate([
                ("demo-ci", f"Demo CI · pull_request #42 · {TESTED}", "pull_request"),
                ("database", f"PostgreSQL · pull_request #42 · {TESTED}", "pull_request"),
                ("acceptance-integrity", f"Integrity · PR #42 · {BASE}", "pull_request_target"),
            ], 1)
        ]
        self.payloads = {
            f"git/commits/{MERGE}": self.merge, f"git/commits/{TESTED}": self.tested,
            f"commits/{MERGE}/pulls": [self.pr],
            f"actions/runs?head_sha={HEAD}&per_page=100": dict(total_count=3, workflow_runs=self.runs),
        }
        for number, name in enumerate(("demo-gate", "database", "acceptance-integrity"), 1):
            self.payloads[f"actions/runs/{number}/jobs?filter=latest&per_page=100"] = dict(
                total_count=1, jobs=[dict(name=name, status="completed", conclusion="success")])

    def mode(self):
        return decide(self.event, REPO, MERGE, self.payloads.__getitem__)[0]

    def test_matching_successful_pr(self):
        self.assertEqual(self.mode(), "reuse")

    def test_required_job_must_have_run(self):
        for run in self.runs:
            receipt = self.payloads[f"actions/runs/{run['id']}/jobs?filter=latest&per_page=100"]
            job, = receipt["jobs"]
            for status in ("skipped", "cancelled", "failure", None):
                with self.subTest(workflow=run["name"], conclusion=status):
                    job["conclusion"] = status
                    self.assertEqual(self.mode(), "full")
            job["conclusion"] = "success"
            receipt["jobs"] = []
            receipt["total_count"] = 0
            self.assertEqual(self.mode(), "full")
            receipt.update(jobs=[job], total_count=1)

    def test_fallbacks(self):
        for item, field, values in [
            (self.event, "forced", [True]), (self.event, "before", [HEAD]),
            (self.merge, "parents", [[], [dict(sha=BASE)]]),
            (self.tested, "parents", [self.merge["parents"][::-1]]),
            (self.tested["tree"], "sha", [HEAD, None]),
            (self.pr, "number", [43]), (self.pr, "merged_at", [None]),
            (self.pr["head"]["repo"], "full_name", ["fork/demo"]),
            (self.runs[0], "display_title", [None, "", "old format"]),
            (self.runs[1], "display_title", [f"PostgreSQL · pull_request #42 · {HEAD}"]),
            (self.runs[2], "display_title", [f"Integrity · PR #42 · {HEAD}"]),
            (self.runs[0], "event", ["push"]),
        ] + [(run, "conclusion", ["failure", "cancelled", "skipped", None]) for run in self.runs]:
            original = item[field]
            for value in values:
                with self.subTest(field=field, value=value):
                    item[field] = value
                    self.assertEqual(self.mode(), "full")
            item[field] = original
        self.merge["tree"]["sha"] = self.tested["tree"]["sha"] = None
        self.assertEqual(self.mode(), "full")

    def test_missing_or_newer_failure(self):
        self.runs.append(dict(self.runs[0], id=4, conclusion="failure"))
        self.assertEqual(self.mode(), "full")  # truncated history
        self.runs.pop(0)
        self.assertEqual(self.mode(), "full")
        self.runs.pop()
        self.assertEqual(self.mode(), "full")

    def test_unavailable_api(self):
        def timeout(path):
            raise TimeoutExpired(path, 12)
        self.assertEqual(decide(self.event, REPO, MERGE, timeout)[0], "full")


if __name__ == "__main__":
    unittest.main()
