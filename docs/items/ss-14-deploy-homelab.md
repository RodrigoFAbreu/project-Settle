# ss-14-deploy-homelab

Deploy the server and PostgreSQL on the homelab

This is **homelab-gitops work, not a Controller item**: it changes `RodrigoFAbreu/homelab-gitops`, not this
repository. Promote it to `next` only when someone (the homelab session) will run it.

## Decisions (owner, 2026-12-13)

- **Where:** `amd64-node-01` (the Nitro 5; always on). It holds the application, PostgreSQL and the data
  volume. The application and SignalHub may move to other worker nodes later (`arm-node-01`); `homelab-control`
  becomes the control node only. The manifests take the node name as a value so a move is a values change.
- **How:** the existing `postgresql` and `local-storage` charts and the `backend-app` chart, started small:
  a retained local volume of about 5 Gi under `/srv/homelab/data/settle/postgres`, grown later if needed.
- **Access:** LAN and tailnet only, no login. Authentication is a separate project (one login service for the
  whole cluster) and is out of scope here.
- **Backups:** the homelab standard, **7 daily, 4 weekly and 3 monthly** copies, to three on-site locations:
  the Nitro's HDD, `homelab-control`, and `arm-node-01`'s disk once it joins the cluster. There is no off-site
  copy for now. Settle's database is added to the platform backup helper on purpose (it fails closed on
  anything it has not reviewed). A dump on the same machine as the database is not enough; a second site must
  hold it.
- **Cut-over:** the data that exists today lives in each device's browser. After the deployment, each device
  that holds data you care about runs the import of `ss-12` (it copies and never deletes), the fullest device
  first, then switches to the server store. Keep the local data until the same households show on a second
  device.

## What to do

- A `settle-server` workload and a PostgreSQL with the retained local volume on `amd64-node-01`, health
  checks, resource limits and the node selector; the database URL as a private Secret created outside Git; a
  NetworkPolicy like SignalHub's.
- Switch `settle.home.arpa` from the static `settle` image to the server image, keeping the static
  deployment's values in Git as the rollback.
- Image Updater annotations for `ghcr.io/rodrigofabreu/settle-server` (digest tracking, the multi-architecture
  manifest of `ss-13b`).
- Backup and restore coverage for the database in the platform backup tooling, copies at the three sites, and
  a **restore drill** (a dump restored into a scratch database, row counts compared).
- Update the Settle service page in `homelab-docs` and the verification record.

## Verification

Two browsers on two machines see the same household; a redeploy of the app and a restart of the database
keep the data; a restore from backup brings it back; private HTTPS and the Tailscale path still work; the data
that was in the browsers is in the database.
