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

## Logs

One JSON object per line on standard output. The code logs only fixed
messages, the method, the status, the duration and a matched route's own
name: never a URL, query string, header, body or the configuration. A test
(`src/handler.test.ts`) enforces it.

## Shutdown

`SIGTERM` or `SIGINT` stops accepting connections, lets requests in flight
finish and exits 0; after 10 seconds it cuts off what is left. A second signal
exits 1 at once.
