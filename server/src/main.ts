import { ConfigError, loadConfig } from './config.ts'
import { createLogger } from './log.ts'
import { startServer } from './server.ts'

const logger = createLogger((line) => process.stdout.write(line))

let config
try {
  config = loadConfig(process.env)
} catch (error) {
  if (error instanceof ConfigError) {
    process.stderr.write(`${error.message}\n`)
    process.exit(1)
  }
  throw error
}

let running
try {
  running = await startServer(config, logger)
} catch (error) {
  if (error instanceof ConfigError) {
    process.stderr.write(`${error.message}\n`)
    process.exit(1)
  }
  throw error
}
logger.info('listening', { port: running.port, version: config.version })

let stopping = false
const stop = () => {
  if (stopping) {
    logger.error('second signal, exiting at once')
    process.exit(1)
  }
  stopping = true
  logger.info('shutting down')
  void running.shutdown().then(() => {
    logger.info('stopped')
    process.exit(0)
  })
}
process.on('SIGTERM', stop)
process.on('SIGINT', stop)
