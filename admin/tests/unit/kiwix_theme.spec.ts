import * as assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  KIWIX_THEME_FILES,
  syncKiwixTheme,
  withKiwixThemeEnv,
} from '../../app/utils/kiwix_theme.js'
import { determineFileType } from '../../app/utils/fs.js'
import { KIWIX_THEME_DIR_NAME, KIWIX_THEME_ENV } from '../../constants/kiwix.js'

// install/kiwix-theme is what the Dockerfile copies to /app/assets/kiwix-theme.
const BUNDLED = join(process.cwd(), '..', 'install', 'kiwix-theme')

async function withTempDirs(fn: (src: string, dest: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'kiwix-theme-'))
  try {
    const src = join(root, 'src')
    await mkdir(src)
    for (const name of KIWIX_THEME_FILES) await writeFile(join(src, name), `v1 ${name}`)
    await fn(src, join(root, 'zim', KIWIX_THEME_DIR_NAME))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

test('syncKiwixTheme installs every file into a missing folder', async () => {
  await withTempDirs(async (src, dest) => {
    assert.deepEqual(await syncKiwixTheme(src, dest), [...KIWIX_THEME_FILES])
    for (const name of KIWIX_THEME_FILES) {
      assert.equal(await readFile(join(dest, name), 'utf8'), `v1 ${name}`)
    }
  })
})

test('syncKiwixTheme rewrites only files that changed', async () => {
  await withTempDirs(async (src, dest) => {
    await syncKiwixTheme(src, dest)
    assert.deepEqual(await syncKiwixTheme(src, dest), [])
    await writeFile(join(src, 'polyfills.js'), 'v2')
    assert.deepEqual(await syncKiwixTheme(src, dest), ['polyfills.js'])
    assert.equal(await readFile(join(dest, 'polyfills.js'), 'utf8'), 'v2')
  })
})

// The theme folder lives under storage/zim, which "Scan storage" walks for
// Knowledge Base files. None of the theme files may look like a document.
test('the theme files are never picked up by the Knowledge Base scan', () => {
  for (const name of KIWIX_THEME_FILES) {
    assert.equal(determineFileType(name), 'unknown', name)
  }
})

test('withKiwixThemeEnv adds the theme env once', () => {
  const env = withKiwixThemeEnv(['PATH=/usr/bin'])
  assert.deepEqual(env, ['PATH=/usr/bin', KIWIX_THEME_ENV])
  assert.deepEqual(withKiwixThemeEnv(env), env)
})

test('withKiwixThemeEnv keeps a customization the user set up themselves', () => {
  const env = ['KIWIX_SERVE_CUSTOMIZED_RESOURCES=/data/mine/list.txt']
  assert.deepEqual(withKiwixThemeEnv(env), env)
})

test('the bundled resource list points Kiwix at the bundled files', async () => {
  const list = await readFile(join(BUNDLED, 'resources.list'), 'utf8')
  assert.equal(
    KIWIX_THEME_ENV,
    `KIWIX_SERVE_CUSTOMIZED_RESOURCES=/data/${KIWIX_THEME_DIR_NAME}/resources.list`
  )
  const lines = list.trim().split('\n')
  assert.ok(lines.length > 0)
  for (const line of lines) {
    // kiwix-serve format: <url> <mime type> <file path>
    const [url, mime, path] = line.split(' ')
    assert.match(url, /^\/skin\//)
    assert.ok(mime)
    const prefix = `/data/${KIWIX_THEME_DIR_NAME}/`
    assert.ok(path.startsWith(prefix), path)
    assert.ok((KIWIX_THEME_FILES as readonly string[]).includes(path.slice(prefix.length)), path)
  }
})

test("the replacement polyfills.js keeps kiwix-serve's own polyfill", async () => {
  const js = await readFile(join(BUNDLED, 'polyfills.js'), 'utf8')
  assert.match(js, /String\.prototype\.replaceAll = function/)
})
