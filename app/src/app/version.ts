/**
 * The release this build was made from. The release build sets
 * `VITE_SETTLE_VERSION` (`scripts/release/build.sh`); any other build, such as
 * the dev server, reports `dev`.
 */
export function appVersion(): string {
  const version: unknown = import.meta.env.VITE_SETTLE_VERSION
  return typeof version === 'string' && version !== '' ? version : 'dev'
}
