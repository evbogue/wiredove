import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { resolve } from 'node:path'

export async function launchAPDS(data) {
  const child = spawn(process.execPath, ['serve-node.mjs'], {
    cwd: process.env.APDS_TEST_CHECKOUT || resolve(import.meta.dirname, '../../../../apds'),
    env: { ...process.env, APDS_DATA_DIR: data, APDS_HOST: '127.0.0.1', APDS_PORT: '0', APDS_PEER: '', APDS_GIT_REPOS: '' }
  })
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return
    const exited = once(child, 'exit')
    child.kill('SIGTERM')
    await exited
  }
  const origin = await new Promise((resolve, reject) => {
    let logs = ''
    const timeout = setTimeout(() => reject(new Error('APDS startup timed out: ' + logs)), 5000)
    child.stdout.on('data', bytes => {
      logs += bytes
      const match = /APDS Node listening on (127\.0\.0\.1:\d+)/.exec(logs)
      if (!match) return
      clearTimeout(timeout)
      resolve('http://' + match[1])
    })
    child.stderr.on('data', bytes => { logs += bytes })
    child.once('exit', code => { clearTimeout(timeout); reject(new Error('APDS exited ' + code + ': ' + logs)) })
    child.once('error', error => { clearTimeout(timeout); reject(error) })
  }).catch(async error => { await stop(); throw error })
  return { origin, stop }
}
