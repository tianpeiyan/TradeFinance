"""Classify Git objects only. In PRs this file is extracted from the trusted base."""
import os
import re
import subprocess
import sys

# The trusted baseline defines navigation by action, never by possible captions.
# Only the literal argument can differ. Exclude interpolation, escapes and markup.
NAVIGATION = re.compile(r"\bbutton\('([\u4e00-\u9fff]+)', '(previous|next|open-party|reset-search)'(?=[,)])")
# Existing rules rooted in the account section of the party page. Keep the
# selectors and declarations identical except for ordinary spacing values.
ACCOUNT_RULE = re.compile(r"^(\.bank-[a-z-]+(?:[ >]+\.?[a-z-]+)*\s*\{)([^{}]*)\}", re.M)
SPACING = re.compile(r"((?:^|;)\s*(?:gap|(?:margin|padding)(?:-[a-z-]+)?)\s*:\s*)"
                     r"[0-9]{1,2}px(?:\s+[0-9]{1,2}px){0,3}(?=\s*;)")


def layout(text):
    def normalize(rule):
        return rule[1] + SPACING.sub(r"\1\0", rule[2]) + "}"
    return ACCOUNT_RULE.sub(normalize, text)


def git(*args):
    return subprocess.check_output(["git", *args], stderr=subprocess.PIPE)


def referenced(base, path, before, left, right):
    # Include both spellings, tests and other production consumers. A failed
    # search is a planning error, not proof that there are no references.
    if before.count(left) != 1 or right in before.replace(left, "", 1):
        return True
    command = ["git", "grep", "-a", "-q", "-F", "-e", left, "-e", right, base, "--",
               "web", "server", "src/compact.css", "src/ui-motion.css",
               "src/ui-context.mjs", "src/ui-motion.mjs", "src/form-validation.mjs",
               "src/table-layout.mjs", "acceptance/accounts", "acceptance/standalone",
               "acceptance/regressions", ":(exclude)" + path]
    code = subprocess.run(command, check=False).returncode
    if code not in (0, 1):
        raise RuntimeError("Cannot check label consumers")
    return code == 0


def classify(base, candidate):
    if not all(re.fullmatch(r"[a-f0-9]{40}", oid) for oid in (base, candidate)):
        raise ValueError("Use full Git object IDs")
    raw = git("diff", "--no-renames", "--raw", "--no-abbrev", "-z", base, candidate, "--")
    # Any additional change (even in the same file), new path, mode change,
    # deletion, rename or unknown byte sequence stays on the complete path.
    match = re.fullmatch(rb":100644 100644 ([a-f0-9]{40}) ([a-f0-9]{40}) M\0([^\0]+)\0", raw)
    if not match:
        return "full", "not a single ordinary modification"
    path = os.fsdecode(match[3])
    if path not in ("web/parties.js", "web/trade.js", "web/style.css"):
        return "full", "outside the reviewed display sites"
    try:
        before, after = (git("cat-file", "blob", blob).decode("utf-8") for blob in match.groups()[:2])
    except UnicodeDecodeError:
        return "full", "unknown content"
    if "\0" in before or "\0" in after:
        return "full", "non-text content"
    if path == "web/style.css":
        if layout(before) == layout(after):
            return "parties", "account section spacing only"
    else:
        for old in NAVIGATION.finditer(before):
            new = NAVIGATION.match(after, old.start())
            if new and before[:old.start(1)] + new[1] + before[old.end(1):] == after:
                if referenced(base, path, before, old[1], new[1]):
                    return "full", "possible selector or logic dependency"
                return "quick", f"{path} navigation caption only ({old[2]})"
    return "full", "unrecognized or mixed edit"


if __name__ == "__main__":
    scope, reason = classify(*sys.argv[1:])
    note = f"Scope: {scope} · {reason} · base {sys.argv[1]} · candidate {sys.argv[2]}"
    print(note, file=sys.stderr)
    if "GITHUB_STEP_SUMMARY" in os.environ:
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as summary:
            print(note, file=summary)
    print(scope)
