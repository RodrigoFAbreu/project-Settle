# ss-13b-amd64-images

Publish the Settle images for amd64 as well

**Complexity:** low. 2 checkpoint(s) at most, one milestone, one squash-merged pull request, releasable alone. Part of M5.5 (`docs/items/milestone-5-5.md`).

## Why

The homelab will run the Settle server on `amd64-node-01` (the Nitro 5: always on, and the GPU for the later
receipt experiments). Both Settle images are published for linux/arm64 only, because they were first built for
the Raspberry Pi workers. The server cannot be deployed on an amd64 node until the image exists for that
architecture.

## What to do

Publish `ghcr.io/rodrigofabreu/settle-server` (and, so a node can host either, `ghcr.io/rodrigofabreu/settle`)
as one multi-architecture manifest, linux/amd64 and linux/arm64, under the same tags as today (`X.Y.Z`, the
commit sha, and `latest` promoted the same way):
- `build-and-publish.yml` builds both architectures and pushes one manifest list; the way to build the second
  architecture (emulation on the existing runner, or a native runner per architecture) is the plan's decision;
- the `tests.yml` image job builds both architectures and runs the smoke test on each one that can run on the
  runner (the other builds only);
- the image contents, the user, the read-only root and the smoke test's checks do not change.

## Rules

- The release version, tags and `latest` behave as before; a pull from an arm64 node keeps working unchanged.
- Do not change the Dockerfiles' contents beyond what a second architecture needs.

Plans carry the rules in `CLAUDE.md` ("Running under the Controller"). Real receipts never enter Git.

The plan's header must carry exactly one line of this form, with nothing after the closing backtick: ``Pull request title: `build: publish the Settle images for amd64 as well` ``.
