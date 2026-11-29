import type { IncomingMessage } from 'node:http'

export interface Identity {
  readonly kind: 'anonymous'
}

/**
 * Turns a request into an identity (ADR 0007, decision 10). Fixed for now:
 * nothing trusts it, and the health route ignores it. Later slices replace
 * the body, not the shape.
 */
export function identify(_req: IncomingMessage): Identity {
  return { kind: 'anonymous' }
}
