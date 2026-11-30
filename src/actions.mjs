// The few GitHub Actions runner calls the action needs (inputs, outputs, the job summary, log
// lines), on the runner's files and environment, with no dependencies.
import { appendFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'

export function createRunner(env = process.env, out = process.stdout) {
  const escape = (s) => `${s}`.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')
  const line = (s) => out.write(`${s}\n`)
  return {
    input(name, fallback = '') {
      const value = env[`INPUT_${name.replace(/ /g, '_').toUpperCase()}`]
      return value === undefined || value.trim() === '' ? fallback : value.trim()
    },
    bool(name, fallback = false) {
      const value = this.input(name, '')
      if (!value) return fallback
      if (/^(true|yes|on|1)$/i.test(value)) return true
      if (/^(false|no|off|0)$/i.test(value)) return false
      throw new Error(`Input ${name} must be true or false, not "${value}".`)
    },
    list(name) {
      return this.input(name, '').split(/[\n,]/).map((s) => s.trim()).filter(Boolean)
    },
    secret(value) {
      if (value) line(`::add-mask::${escape(value)}`)
    },
    output(name, value) {
      const file = env.GITHUB_OUTPUT
      const text = `${value ?? ''}`
      if (!file) return line(`${name}=${text}`)
      const delimiter = `ghadelimiter_${randomUUID()}`
      appendFileSync(file, `${name}<<${delimiter}\n${text}\n${delimiter}\n`)
    },
    summary(markdown) {
      if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${markdown}\n`)
    },
    info: (s) => line(s),
    warning: (s) => line(`::warning::${escape(s)}`),
    error: (s) => line(`::error::${escape(s)}`),
  }
}
