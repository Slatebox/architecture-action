// The action's entry point, as the runner starts it (dist/index.mjs is this, bundled).
import { createRunner } from './actions.mjs'
import { createGitHub } from './github.mjs'
import { createSlatebox } from './slatebox.mjs'
import { main } from './main.mjs'

const runner = createRunner()
try {
  const token = runner.input('github-token', process.env.GITHUB_TOKEN || '')
  if (!token) throw new Error('No GitHub token: leave github-token at its default (the workflow token) or give one.')
  const slateboxToken = runner.input('slatebox-token', '')
  runner.secret(slateboxToken)
  const github = createGitHub({ token, apiUrl: process.env.GITHUB_API_URL || 'https://api.github.com' })
  const slatebox = slateboxToken ? createSlatebox({ token: slateboxToken, url: runner.input('slatebox-url', 'https://app.slatebox.com') }) : null
  await main({ runner, github, slatebox })
} catch (error) {
  runner.error(error?.message || `${error}`)
  process.exitCode = 1
}
