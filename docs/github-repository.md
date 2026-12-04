# GitHub repository setup

## Pull requests and checks

The `CI` workflow runs on pull requests to `main`, pushes to `main`, and version tags. Its `Go quality` check verifies formatting, runs `go vet ./...` and `go test ./...`, and builds all Go packages.

The pull request template records the checks and documentation review. Issue forms collect reproducible bug reports and feature proposals. Dependabot checks Go modules and GitHub Actions weekly.

## Default branch rules

The ruleset in `.github/rulesets/default-branch.json` targets whichever branch GitHub currently marks as the default. It requires a pull request and the `Go quality` check, requires the branch to be up to date, resolves review conversations, allows squash merges, and blocks branch deletion and force pushes. It requires no approving review so a single maintainer can merge their own pull request; increase `required_approving_review_count` when another reviewer is available.

After the CI workflow has run once and the `Go quality` check appears in GitHub, an administrator can apply or update the ruleset with:

```sh
gh auth login -h github.com
bash scripts/apply-github-ruleset.sh
```

The GitHub account must have repository administration access. The script also enables squash-only merges and automatic deletion of merged branches. Review existing repository settings before running it if those merge preferences should be preserved.

## Container publishing

Push a version tag such as `v1.2.3` to build and publish both service images to GitHub Container Registry:

- `ghcr.io/justkiet/kai-lite-svc-identity:v1.2.3`
- `ghcr.io/justkiet/kai-lite-svc-agent-mgmt:v1.2.3`

The workflow also publishes a short commit SHA tag. It runs the Go checks before publishing and uses the workflow's `GITHUB_TOKEN`; no registry secret is needed. GitHub Actions must be enabled for the repository, and its token policy must permit the `packages: write` permission. New packages are private by default; change package visibility in GitHub if the images should be public.

This repository does not define a production hosting target. The release workflow delivers versioned container images to GHCR; a deployment job can be added once the target environment is chosen.
