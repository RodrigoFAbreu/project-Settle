/** Only scalars: an object does not type-check, so data cannot slip in. */
export type LogFields = Readonly<Record<string, string | number | boolean>>

export interface Logger {
  info(msg: string, fields?: LogFields): void
  error(msg: string, fields?: LogFields): void
}

/** One JSON object per line. `write` receives the line with its newline. */
export function createLogger(
  write: (line: string) => void,
  now: () => Date = () => new Date(),
): Logger {
  const emit = (level: 'info' | 'error', msg: string, fields?: LogFields) => {
    write(
      JSON.stringify({ ...fields, time: now().toISOString(), level, msg }) +
        '\n',
    )
  }
  return {
    info: (msg, fields) => emit('info', msg, fields),
    error: (msg, fields) => emit('error', msg, fields),
  }
}
