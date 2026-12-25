# Security scans

Stage 10's part that needs no AWS access. `.github/workflows/security.yml` looks for **known** holes in what we ship, every Monday and on a pull request that changes it. It doesn't look for mistakes in our own code: tests and reviews do that.

| Job | Tool | Reads | Turns red on |
| --- | --- | --- | --- |
| `packages` | `pnpm audit` | `pnpm-lock.yaml`, development tools too | HIGH or worse |
| `images` | Trivy | the three built images: Debian or Alpine packages, npm packages, Caddy's Go libraries | HIGH or worse, when a fix exists |
| `infrastructure` | Trivy | Terraform files and Dockerfiles | HIGH or worse |

**Why weekly:** nothing in our repo changes when somebody finds a hole in a package we already use. A scan that runs only on new code would miss it.

**Why it isn't a required check:** a hole published overnight must not block an unrelated bug fix. A red run is work to do, not a stop sign. GitHub emails the owner when a scheduled run fails, and switches schedules off after 60 days without a commit.

## When it is red

1. Open the run and read which image and package it names, and the "Fixed Version" column.
2. **npm package of ours:** update it, or add a narrow override in `pnpm-workspace.yaml`.
3. **Package of the image** (Alpine, Debian, Chromium): change the date in `PACKAGES_AS_OF` in the Dockerfile. Docker reuses a built layer until its text changes, so without a new date the "install the newest" step isn't run again.
4. **Base image** (Node, Caddy): a rebuild takes the newest one of the same tag.
5. **Can't be fixed, or on purpose:** a line in `.trivyignore` with the reason, and `exp:` with a date for anything that a later release will fix.

## First run (2026-12-25)

- npm packages: nothing.
- App and worker images: 22 holes, all in `tar`, a library inside **npm itself**. The app never uses npm, so the images no longer contain it. The best fix for a tool nobody uses is to remove it.
- Web image: 13 in Alpine packages newer than Caddy's image. Fixed with `apk upgrade`.
- Caddy: 8 in its Go libraries. We have the newest Caddy, so they are accepted until 2027-02-01.
- Terraform: 3 choices made for the ₹0 budget (S3's own encryption key, a public subnet, open outbound traffic), accepted with their reasons in `.trivyignore`.

## In an interview

"CI checks my code; a weekly job checks everybody else's code that I ship. The first scan found 22 holes in npm inside my production image, where npm has no job, so I deleted it. What I can't fix has a written reason and an expiry date."

## What stage 10 still needs

A look at the running AWS account (IAM permissions in use, HTTPS from outside, SSM parameters). It needs the owner's sign-in.
