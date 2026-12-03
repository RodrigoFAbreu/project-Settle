# Settle server

The server side of Settle (ADR 0007): TypeScript on Node 24 with the standard
library only, importing the record code in `../shared/` by relative path.
This is the skeleton: it starts, answers `GET /api/health`, logs without ever
logging data, and stops cleanly. No database, ledger route or authentication
yet.

```sh
npm ci
npm start          # node src/main.ts: Node strips the types, no build step
npm run check      # typecheck, lint, format:check and test
```

## Configuration

Read once, in `src/config.ts`. An unset or empty variable counts as unset.

| Variable         | Default     | Meaning                                             |
| ---------------- | ----------- | --------------------------------------------------- |
| `PORT`           | `3000`      | A whole number from 0 to 65535 (0: any free port).  |
| `DATABASE_URL`   | none        | Read and kept, not used yet. Never logged.          |
| `SETTLE_VERSION` | `0.0.0-dev` | Reported by `/api/health`; the image sets it later. |
| `SITE_DIR`       | none        | The built site's directory; see Serving the site.   |

## Serving the site

With `SITE_DIR` set, the server also serves the built site from that directory
(`src/site.ts`), so one origin carries the site and the API and the app's
same-origin Content-Security-Policy stays as it is. Start-up fails naming
`SITE_DIR` unless `index.html` is in it. Unset, every non-API path is the JSON 404.

Routing: a matching route (`GET /api/health`) first; any other path equal to
`/api` or under `/api/` keeps the JSON 404 or 405, never `index.html`; then
`GET` and `HEAD` go to the site and any other method is 405 with
`Allow: GET, HEAD`. The site follows `container/nginx.conf`: a path that is not
a file falls back to `index.html`, except under `/assets/`, `/vendor/` and
`/icons/`, where it is a plain 404; `/assets/` is immutable and everything
else `no-cache`; an `ETag` and `304`; the three security headers; the same
types. The Content-Security-Policy stays in `index.html`'s `<meta>` tag.

Known differences from the static image: **no compression and no `Range`
requests.** nginx gzips text and WASM; this server does not. The deployment is
a private network and the saving is small there; decide it when a deployment
shows it matters.

## Logs

One JSON object per line on standard output. The code logs only fixed
messages, the method, the status, the duration and a matched route's own
name (`site` for every site request): never a URL, query string, header, body or the configuration. A test
(`src/handler.test.ts`) enforces it.

## Shutdown

`SIGTERM` or `SIGINT` stops accepting connections, lets requests in flight
finish and exits 0; after 10 seconds it cuts off what is left. A second signal
exits 1 at once.
