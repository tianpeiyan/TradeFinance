"""On a main push, reuse only matching successful runs for the exact merged PR."""
import json
import os
import re
import subprocess
from pathlib import Path


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def api(path):
    return json.loads(subprocess.check_output(
        ["gh", "api", "repos/" + os.environ["GITHUB_REPOSITORY"] + "/" + path],
        timeout=12,
    ))


def evidence(event, repo, sha, get=api):
    require(event["ref"] == "refs/heads/main" and event["after"] == sha
            and event["forced"] is False, "not a regular main push")
    commit = get("git/commits/" + sha)
    base, head = [parent["sha"] for parent in commit["parents"]]
    for oid in (base, head, commit["tree"]["sha"]):
        require(re.fullmatch("[0-9a-f]{40}", oid) and oid != "0" * 40, "invalid Git object")
    require(base == event["before"] and commit["sha"] == sha, "base changed")
    pr, = [item for item in get(f"commits/{sha}/pulls")
           if item["merge_commit_sha"] == sha and item["merged_at"]
           and item["base"]["ref"] == "main" and item["base"]["repo"]["full_name"] == repo
           and item["head"]["repo"]["full_name"] == repo and item["head"]["sha"] == head]
    number = pr["number"]
    runs = get(f"actions/runs?head_sha={head}&per_page=100")
    require(0 < runs["total_count"] == len(runs["workflow_runs"]), "incomplete run history")

    def latest(filename, trigger):
        matches = [run for run in runs["workflow_runs"]
                   if run["event"] == trigger and run["head_sha"] == head
                   and run["path"] == ".github/workflows/" + filename + ".yml"]
        require(matches, "no run for " + filename)
        run = max(matches, key=lambda item: item["id"])
        require(run["status"] == "completed" and run["conclusion"] == "success"
                and run["head_repository"]["full_name"] == repo, "unverified " + filename)
        return run

    demo = latest("demo-ci", "pull_request")
    database = latest("database", "pull_request")
    guard = latest("acceptance-integrity", "pull_request_target")
    # These titles are generated from event fields by the protected workflows.
    # A run's head_sha alone identifies only the branch, not the tested merge.
    require(isinstance(demo["display_title"], str), "no candidate")
    candidate = demo["display_title"].split()[-1]
    require(re.fullmatch("[0-9a-f]{40}", candidate)
            and demo["display_title"] == f"Demo CI · pull_request #{number} · {candidate}"
            and database["display_title"] == f"PostgreSQL · pull_request #{number} · {candidate}"
            and guard["display_title"] == f"Integrity · PR #{number} · {base}",
            "missing or inconsistent PR evidence")
    tested = get("git/commits/" + candidate)
    require(tested["sha"] == candidate and tested["tree"]["sha"] == commit["tree"]["sha"]
            and [parent["sha"] for parent in tested["parents"]] == [base, head],
            "merge parents or file tree differ")
    # A workflow conclusion alone does not prove that its required job ran.
    for run, name in ((demo, "demo-gate"), (database, "database"), (guard, "acceptance-integrity")):
        receipt = get(f"actions/runs/{run['id']}/jobs?filter=latest&per_page=100")
        jobs = receipt["jobs"]
        require(receipt["total_count"] == len(jobs), "incomplete job history")
        job, = [job for job in jobs if job["name"] == name]
        require(job["status"] == "completed" and job["conclusion"] == "success", "unverified job " + name)
    return f"PR #{number}, candidate {candidate}, tree {tested['tree']['sha']}", [demo, database, guard]


def decide(event, repo, sha, get=api):
    try:
        proof, runs = evidence(event, repo, sha, get)
        links = [f"[{run['name']}](https://github.com/{repo}/actions/runs/{run['id']})" for run in runs]
        return "reuse", f"Reusing {proof}. " + " · ".join(links)
    except (KeyError, IndexError, TypeError, ValueError, OSError, subprocess.SubprocessError) as error:
        return "full", f"Full verification required ({error})."


def main():
    try:
        event = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text())
        require(os.environ["GITHUB_EVENT_NAME"] == "push", "not a push")
        mode, note = decide(event, os.environ["GITHUB_REPOSITORY"], os.environ["GITHUB_SHA"])
    except (KeyError, ValueError, OSError) as error:
        note = f"Full verification required ({error})."
        mode = "full"
    print(note)
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as summary:
        print(note, file=summary)
    with open(os.environ["GITHUB_OUTPUT"], "a") as output:
        print("mode=" + mode, file=output)


if __name__ == "__main__":
    main()
