# Add the server skeleton with a health endpoint: execution plan (Revision 2)

Pull request title: `feat: add the Settle server skeleton with a health endpoint`

- **Work item:** `ss-04-server-skeleton` (product, two checkpoints).
- **Plan revision:** 2.
- **Base commit:** `38c3a32f222a6b345a4c3d3612db84444f6287ff` (`main`).
- **Backlog page:** `docs/items/ss-04-server-skeleton.md`.
- **Registry:** `docs/ai-workflow/registry/ss-04-server-skeleton-registry.json`
- **Requirement mapping:** `docs/ai-workflow/requirements/ss-04-server-skeleton-mapping.json`
- **Artifact declarations:** `docs/ai-workflow/registry/ss-04-server-skeleton-artifacts.json`

## Checkpoints

| id | name | depends_on | complexity | session_target |
| --- | --- | --- | --- | --- |
| CP1 | the package, the server, the logger and the tests | - | 2 | 1 |
| CP2 | the CI job and the docs | CP1 | 1 | 1 |

## Goal

ADR 0007 (decision 2) has a TypeScript server on Node that imports the same
record code as the app, now in `shared/`. Add the first piece of it: a
`server/` package that starts, answers `GET /api/health`, logs without ever
logging data, and stops cleanly. No database, no ledger endpoint, no
authentication: those are later slices (`ss-05` onward).

**What the user sees:** nothing. The app and the release ZIP are unchanged;
the server is not built into the image yet (`ss-05`). What changes is that CI
now also checks `server/`.

**What does not change:** `app/`, `shared/`'s code, the release scripts, the
container image and `app/package-lock.json`.

## Decisions

**The Node standard library, no framework.** One route and a 404 do not need
one, and a framework is a dependency to keep patched on a server that will
hold financial data. `node:http` is enough; a later slice that needs
routing, bodies and validation can justify a framework then, against real
routes. So `server/` has **no runtime dependencies**, only the dev tools the
app already uses, at the app's versions: TypeScript, Vitest, Prettier,
`@types/node`, and the ESLint set the app's config needs (`eslint`,
`@eslint/js`, `typescript-eslint`, `globals`, `eslint-config-prettier`).

**Node runs the TypeScript directly.** The app's Node is 24 (`app/.nvmrc`),
which strips types, and `shared/` already follows the rules that allows
(erasable syntax only, imports with the `.ts` extension). So `npm start` is
`node src/main.ts`: no build step and no output folder, until the image
(`ss-05`) decides how to ship it.

**Shared is imported by relative path**, as the app does
(`../../shared/src/money.ts`), with no alias and no workspace. The server's
`tsc` therefore also checks the `shared/` files it reaches, under the
server's own settings (which add `node` types); `shared/` itself stays
checked standalone by the app's `typecheck`.

**One identity function.** ADR 0007 decision 10 and its slice table put the
function that turns a request into an identity in this slice. `identify(req)`
returns a fixed anonymous identity and the request handler passes it to each
route; the health route ignores it. Nothing trusts it. It is two lines and
gives `ss-10`'s routes the shape ADR 0007 asked for.

**Configuration** is read once, from the environment, by one function:
`PORT` (a whole number from 0 to 65535, default 3000; 0 lets the system pick a
free port, which the tests use), `DATABASE_URL` (read, kept, not used and
never logged, as it will carry a password) and `SETTLE_VERSION` (default
`0.0.0-dev`; the image will set it from the release). An unset or empty
variable counts as unset. An invalid `PORT` stops start-up with a message that
names the variable and the rule. The server listens on all interfaces (it will
run in a container on a private network).

**Logs** are one JSON object per line on standard output: `time`, `level`,
`msg` and optional fields. A field's value can only be a string, number or
boolean (an object does not type-check), and the code logs only fixed
messages, the method, the status, the duration and, for a matched route, the
route's own name. It never logs a URL, a query string, a header, a body or
the configuration. The rule is a test, not a convention (CP1).

**Shutdown.** On `SIGTERM` or `SIGINT` the server stops accepting
connections (`server.close()`), closes the keep-alive connections that are idle
at that moment (`closeIdleConnections()`), lets requests in flight finish, and
exits 0. A connection that is busy when `close()` is called would otherwise stay
open as an idle keep-alive socket after its response, and `close()` would not
complete until the client hung up or the grace timer fired (seen on Node 24 with
`node:http` alone). So `server.ts` wraps the handler: once shutdown has started,
every response is sent with `Connection: close`, and Node closes that socket
when the response ends. A stop during traffic therefore takes as long as the
slowest request, not the grace period. After 10 seconds it closes what is left
(`closeAllConnections()`). A second signal during shutdown exits 1 at once.

**`GET /api/health`** answers 200 with `{"status":"ok","version":"<version>"}`,
`Content-Type: application/json` and `Cache-Control: no-store`. Another method
on that path answers 405 with `Allow: GET`; any other path answers 404
`{"error":"not_found"}`. Both error bodies are fixed text. If a route throws, the handler answers 500
`{"error":"internal"}` (a fixed body) and logs the fixed message
`request failed` with the method and status, never the error's text, which can
quote input; the process keeps running.

<!-- CP1 -->
## CP1: the package, the server, the logger and the tests

**Files:**
`server/package.json`,
`server/package-lock.json`,
`server/tsconfig.json`,
`server/eslint.config.js`,
`server/.prettierrc.json`,
`server/.gitignore`,
`server/README.md`,
`server/src/config.ts`,
`server/src/log.ts`,
`server/src/identity.ts`,
`server/src/handler.ts`,
`server/src/server.ts`,
`server/src/main.ts`,
`server/src/config.test.ts`,
`server/src/log.test.ts`,
`server/src/handler.test.ts`,
`server/src/server.test.ts`,
`server/src/main.test.ts`,
`server/src/sharedWiring.test.ts`

Create the package: `package.json` (private, `type: module`, `engines`
`node ^24`, no `dependencies`, the dev tools above, and the scripts `start`,
`typecheck`, `lint`, `format`, `format:check`, `test` and `check`, named as in
`app/package.json`), its lockfile from `npm install`, a `tsconfig.json` modelled on
`shared/tsconfig.json` (strict, `noEmit`, `erasableSyntaxOnly`,
`allowImportingTsExtensions`, with `types: ["node"]`), an `eslint.config.js`
modelled on the app's (recommended type-checked rules, Node globals, Prettier
last, and none of the React or static-only rules, which are the app's), the
app's Prettier settings and a `.gitignore` for `node_modules/`.

Write the six source files as decided above: `config.ts` (`loadConfig(env)`),
`log.ts` (`createLogger(write)`), `identity.ts` (`identify(req)` and the
`Identity` type), `handler.ts` (`createHandler({ version, logger })`, a plain
`(req, res)` function, so a test can call it without a socket; it catches a
throwing route as decided above), `server.ts`
(`startServer(config, logger)` returns the port and a `shutdown()`; the grace
period is a parameter, defaulting to 10 seconds; it adds `Connection: close`
to responses once shutdown has started) and `main.ts` (loads the
configuration, starts, logs one `listening` line with the port, wires the
signals, exits 0 after a clean shutdown and 1 on a configuration error after
printing its message to standard error). `main.ts` imports nothing from the
others but `config.ts`, `log.ts` and `server.ts`.

**Tests** (Vitest in the Node environment, real sockets on port 0):

- `config.test.ts`: the defaults, each variable read, an unset and an empty
  value, and `PORT` rejected for `abc`, `-1`, `70000`, `80.5` and `8080x`, with a
  message that does not contain `DATABASE_URL`'s value.
- `log.test.ts`: one valid JSON line per call with `time`, `level` and `msg`;
  the fields are merged in; a call that passes an object as a field value
  carries a `@ts-expect-error` comment, so `typecheck` proves the type refuses it.
- `handler.test.ts`: the health body, status and both headers; 405 with
  `Allow` on `POST /api/health`; 404 for `/`, `/api/ledger` and `/api/health/x`;
  `identify` is called once per request; a route that throws (a test route
  injected into the handler) gives 500 with the fixed body and one fixed log
  line, and no error text, and the next request is still answered. **The
  privacy rule:** requests whose path, query, headers and body carry the marker
  `SECRET-MARKER-123` produce log lines and response bodies that contain the
  marker nowhere, including on the 404, 405 and 500 paths.
- `server.test.ts`: it starts, answers over a real socket and stops;
  `shutdown()` resolves with an idle keep-alive connection open; **the
  in-flight case uses a keep-alive client** (a `node:http` agent with
  `keepAlive: true`) and a grace period of 5 s: a request of about 200 ms is
  held open when `shutdown()` is called, it still completes with
  `Connection: close`, and `shutdown()` resolves within 1 s of the response, far
  short of the grace period (this is what a pooled `fetch` or a reverse proxy
  does, and it fails without the `Connection: close` wrapper); with a grace
  period of 50 ms a request that never finishes is cut off and `shutdown()`
  still resolves.
- `main.test.ts`: starts `node src/main.ts` as a child process with
  `PORT=0`, reads the port from its `listening` line, gets
  `/api/health`, sends `SIGTERM`, and expects exit code 0 and a final shutdown
  line; with `PORT=abc` it exits 1 and names `PORT` on standard error. Both runs
  set `DATABASE_URL=postgres://user:SECRET-MARKER-123@db/x`, and the marker
  appears nowhere in either run's standard output or standard error (the
  configuration is in scope in `main.ts`, not in the handler). A second test
  holds a request open, sends `SIGTERM` and then a second `SIGTERM`, and expects
  exit code 1 at once, well before the grace period. This is the proof that Node itself, not only Vite, runs the source without a build.
- `sharedWiring.test.ts`: imports `cents` and `add` from
  `../../shared/src/money.ts` and asserts a sum, and runs the same import in a
  child Node process (an absolute `file:` URL import) so Node's own resolution
  of `shared/` is checked too. This is the "imports the shared package" proof.

Then run, from `server/` after `npm ci` from the lockfile: `typecheck`, `lint`,
`format:check` and `test` all pass. Each of three deliberate breaks is tried
alone, then reverted: a type error in `handler.ts` fails `typecheck`; an
unused variable fails `lint`; a badly formatted line fails `format:check`. A
`console.log(req.url)` added to `handler.ts` makes the privacy test fail.

**Migration:** none; there is no stored data.
<!-- /CP1 -->

<!-- CP2 -->
## CP2: the CI job and the docs

**Files:**
`.github/workflows/tests.yml`,
`CLAUDE.md`,
`shared/README.md`

Add a `server` job to `.github/workflows/tests.yml`, next to `app`: checkout,
`actions/setup-node` with `node-version-file: app/.nvmrc` and the cache
keyed on `server/package-lock.json`, then `npm ci`, `npm run typecheck`,
`npm run lint`, `npm run format:check` and `npm test`, with
`working-directory: server`. It needs no sudo, no browser and no model
download. `ci.yml` is not edited: `CI passed` waits on the whole `tests`
workflow, so the new job is waited for by construction. Update the header
comment of `tests.yml` (a line for the new job), the testing line in
`CLAUDE.md` (the server's checks run in `server/`) and `shared/README.md`
(the later `server/` now exists and imports it the same way, by relative path;
its checks run from `server/` as well).

**Tests:** the job cannot run here, so it is proven on the pull request: the
`server` job runs green in the `Tests` workflow and `CI passed` includes it. The
YAML is checked for syntax locally. The same four commands pass from a clean
`npm ci` in `server/`, which is what the job runs, and the app's four checks
still pass with unchanged counts (the app's tests, lint and build do not see
`server/`). `scripts/release/build.sh 0.0.0-local` and `verify.sh` pass and the
ZIP's file list equals the one on the base commit.

**Migration:** none.
<!-- /CP2 -->

## Out of scope

A database or `DATABASE_URL`'s use, any ledger route, authentication, a
framework, a build step or output folder for `server/`, the container image
and serving the site (`ss-05`), the release scripts, npm workspaces, an
import alias, changes to `shared/`'s code and any change to `app/`.

## Pull request

`feat: add the Settle server skeleton with a health endpoint`. A new
feature, so the release is a minor one; the released site and image are
unchanged until `ss-05`.
