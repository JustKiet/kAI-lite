#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"

if ! command -v gh >/dev/null 2>&1; then
  echo "GitHub CLI (gh) is required." >&2
  exit 1
fi

if ! gh auth status -h github.com >/dev/null 2>&1; then
  echo "Authenticate with GitHub CLI first: gh auth login -h github.com" >&2
  exit 1
fi

repo="$(gh repo view --json nameWithOwner --jq '.nameWithOwner')"
ruleset_id="$(gh api "repos/${repo}/rulesets?per_page=100" --jq '[.[] | select(.name == "Protect default branch") | .id] | first // empty')"
payload=".github/rulesets/default-branch.json"

if [[ -n "$ruleset_id" ]]; then
  gh api --method PUT "repos/${repo}/rulesets/${ruleset_id}" --input "$payload"
else
  gh api --method POST "repos/${repo}/rulesets" --input "$payload"
fi

gh api --method PATCH "repos/${repo}" \
  -F allow_squash_merge=true \
  -F allow_merge_commit=false \
  -F allow_rebase_merge=false \
  -F delete_branch_on_merge=true
