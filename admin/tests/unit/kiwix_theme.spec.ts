import * as assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createContext, runInContext } from 'node:vm'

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

// --- "Hide versions already included in a bigger one" (#1847) ---

type Book = { file: string; name?: string; flavour?: string; language?: string; date?: string }

/** One <entry> as kiwix-serve 3.8 writes it. The entry id is the file name. */
function entry({ file, name = '', flavour = '', language = 'eng', date = '2026-01-01' }: Book) {
  return `<entry>
    <id>${file}</id>
    <title>Same title</title>
    <updated>${date}T00:00:00Z</updated>
    <language>${language}</language>
    <name>${name}</name>
    <flavour>${flavour}</flavour>
    <link rel="http://opds-spec.org/image/thumbnail" href="/i/?size=48" type="image/png;width=48"/>
    <link type="text/html" href="/content/${file}" />
    <author><name>Author</name></author>
    <publisher><name>openZIM</name></publisher>
  </entry>`
}

const WIKI: Book[] = [
  { file: 'wiki_en_all_mini_2026-09', name: 'wiki_en_all', flavour: 'mini' },
  { file: 'wiki_en_movies_maxi_2026-10', name: 'wiki_en_movies', flavour: 'maxi' },
  { file: 'wiki_en_all_maxi_2026-01', name: 'wiki_en_all', flavour: 'maxi' },
  { file: 'wiki_en_all_nopic_2026-12', name: 'wiki_en_all', flavour: 'nopic' },
]

/**
 * Runs the bundled polyfills.js in a stand-in for the library page: just the elements it
 * looks for, and a catalog holding `books`. `batch` asks for cards the way Kiwix's
 * index.js does and returns the book count and entry ids it would show.
 */
async function libraryPage(
  books: Book[],
  opts: { storage?: Record<string, string> | 'blocked'; article?: boolean; feed?: string } = {}
) {
  const requests: string[] = []
  const events: string[] = []
  const handlers: Record<string, () => void> = {}
  const controls: any[] = []

  const element = (tag: string): any => ({
    tag,
    children: [] as any[],
    listeners: {} as Record<string, () => void>,
    classList: { add() {}, remove() {}, toggle() {} },
    setAttribute() {},
    appendChild(child: any) {
      child.parentNode = this
      this.children.push(child)
    },
    addEventListener(name: string, fn: () => void) {
      this.listeners[name] = fn
    },
  })
  const filters = {
    ...element('div'),
    appendChild: (label: any) => {
      label.remove = () => controls.splice(controls.indexOf(label), 1)
      controls.push(label)
    },
  }
  const checkbox = () => controls[0]?.children[0]
  // One card per book, as on a page where every version is shown.
  const cards = books.map((book) => {
    const card: any = {
      getAttribute: () => book.file,
      querySelector: (selector: string) => (selector === '.nomad-version' ? card.label : language),
    }
    const language = {
      insertAdjacentElement(_where: string, label: any) {
        card.label = label
        label.remove = () => delete card.label
      },
    }
    return card
  })

  const document: any = {
    documentElement: element('html'),
    head: element('head'),
    createElement: element,
    getElementById: (id: string) => (checkbox()?.id === id ? checkbox() : null),
    querySelector: (selector: string) =>
      opts.article || selector === '.kiwixNav' || selector.startsWith('#kiwixtoolbar')
        ? null
        : selector === '.kiwixNav__filters'
          ? filters
          : element('div'),
    querySelectorAll: (selector: string) => (selector === '.book__list .book' ? cards : []),
    addEventListener(name: string, fn: () => void) {
      const earlier = handlers[name]
      handlers[name] = () => {
        earlier?.()
        fn()
      }
    },
  }
  const stored = { ...(opts.storage === 'blocked' ? {} : opts.storage) }
  const blocked = () => {
    if (opts.storage === 'blocked') throw new Error('storage is blocked')
  }
  const kiwixFetch = async (url: string) => {
    requests.push(url)
    const query = new URL(url, 'http://kiwix').searchParams
    const found = books.filter((b) => !query.get('lang') || b.language === query.get('lang'))
    const start = Number(query.get('start'))
    const count = Number(query.get('count'))
    const sent = count < 0 ? found : found.slice(start, start + count)
    return new Response(
      opts.feed ??
        `<feed><id>f</id><totalResults>${found.length}</totalResults>${sent.map(entry).join('')}</feed>`
    )
  }
  const window: any = {
    fetch: kiwixFetch,
    Response,
    MutationObserver: class {
      observe() {}
    },
    addEventListener() {},
    dispatchEvent: (event: Event) => events.push(event.type),
    localStorage: {
      getItem: (key: string) => (blocked(), stored[key] ?? null),
      setItem: (key: string, value: string) => (blocked(), (stored[key] = value)),
    },
  }
  const js = await readFile(join(BUNDLED, 'polyfills.js'), 'utf8')
  Object.assign(window, { window, document, Event })
  runInContext(js, createContext(window))
  handlers.DOMContentLoaded()

  return {
    requests,
    events,
    stored,
    checkbox,
    labels: () => cards.map((card) => card.label?.textContent ?? null),
    patched: () => window.fetch !== kiwixFetch,
    click() {
      checkbox().checked = !checkbox().checked
      checkbox().listeners.change()
    },
    async batch(start: number, count: number, query = '') {
      const resp = await window.fetch(`/catalog/v2/entries?start=${start}&count=${count}${query}`)
      const text: string = await resp.text()
      await new Promise((resolve) => setImmediate(resolve))
      return {
        total: Number(/<totalResults>(\d+)</.exec(text)?.[1]),
        ids: [...text.matchAll(/<entry>\s*<id>([^<]*)/g)].map((m) => m[1]),
      }
    },
    async total() {
      const { total } = await this.batch(0, 20)
      return total
    },
  }
}

/** The cards left of `books` with the checkbox on. */
async function shown(books: Book[]) {
  const page = await libraryPage(books)
  const { total, ids } = await page.batch(0, 100)
  assert.equal(total, ids.length)
  return ids
}

test('the library shows the fullest version of each title by default', async () => {
  const page = await libraryPage(WIKI)
  assert.deepEqual(await page.batch(0, 20), {
    total: 2,
    ids: ['wiki_en_movies_maxi_2026-10', 'wiki_en_all_maxi_2026-01'],
  })
  assert.equal(page.checkbox().checked, true)
})

test('versions rank full, maxi, no flavour, nopic, mini', async () => {
  const fullestFirst = ['full', 'maxi', '', 'nopic', 'mini'].map((flavour, i) => ({
    file: `w_en${flavour && `_${flavour}`}_202${i}-01`,
    name: 'w_en',
    flavour,
  }))
  for (let i = 0; i < fullestFirst.length; i++) {
    assert.deepEqual(await shown(fullestFirst.slice(i).reverse()), [fullestFirst[i].file])
  }
})

test('the flavour comes from the file name when missing, and may be written _maxi', async () => {
  assert.deepEqual(
    await shown([
      { file: 'w_en_nopic_2026-12', name: 'w_en' },
      { file: 'w_en_maxi_2021-03', name: 'w_en', flavour: '_maxi' },
    ]),
    ['w_en_maxi_2021-03']
  )
})

test('the newest of the same flavour stays, including a second edition in one month', async () => {
  assert.deepEqual(
    await shown([
      { file: 'b_en_2026-11', name: 'b_en', date: '2026-11-02' },
      { file: 'b_en_2026-11a', name: 'b_en', date: '2026-11-13' },
      { file: 'b_en_2026-03', name: 'b_en', date: '2026-03-06' },
    ]),
    ['b_en_2026-11a']
  )
})

test('other languages, unknown flavours and nameless books are not hidden', async () => {
  const books = [
    { file: 'w_maxi_2026-01', name: 'w', flavour: 'maxi' },
    { file: 'w_mini_2026-01', name: 'w', flavour: 'mini', language: 'fra' },
    { file: 'w_special_2026-01', name: 'w', flavour: 'special' },
    { file: 'mine', name: '' },
    { file: 'yours', name: '' },
  ]
  assert.deepEqual(
    await shown(books),
    books.map((b) => b.file)
  )
})

test('loading more on scroll pages through the shortened list with one request', async () => {
  const books = Array.from({ length: 5 }, (_, i) => [
    { file: `t${i}_mini_2026-01`, name: `t${i}`, flavour: 'mini' },
    { file: `t${i}_maxi_2026-01`, name: `t${i}`, flavour: 'maxi' },
  ]).flat()
  const page = await libraryPage(books)
  const batches = [await page.batch(0, 2), await page.batch(2, 2), await page.batch(4, 2)]
  assert.deepEqual(
    batches.map((b) => b.total),
    [5, 5, 5]
  )
  assert.deepEqual(
    batches.flatMap((b) => b.ids),
    [0, 1, 2, 3, 4].map((i) => `t${i}_maxi_2026-01`)
  )
  assert.equal(page.requests.length, 1)
})

test("Kiwix's own filters are passed on", async () => {
  const page = await libraryPage([...WIKI, { file: 'w_fr_2026-01', name: 'w', language: 'fra' }])
  assert.deepEqual(await page.batch(0, 20, '&lang=fra'), { total: 1, ids: ['w_fr_2026-01'] })
  assert.deepEqual(page.requests, ['/catalog/v2/entries?start=0&count=-1&lang=fra'])
})

test('unchecking shows every version, reloads the cards and is remembered', async () => {
  const page = await libraryPage(WIKI)
  await page.batch(0, 20)
  page.click()
  assert.deepEqual(page.events, ['hashchange'])
  assert.equal(await page.total(), 4)

  const later = await libraryPage(WIKI, { storage: page.stored })
  assert.equal(await later.total(), 4)
  assert.equal(later.checkbox().checked, false)
})

test('with the checkbox off, titles with other versions are labelled', async () => {
  const page = await libraryPage(WIKI)
  await page.total()
  assert.deepEqual(page.labels(), [null, null, null, null])
  page.click()
  // The label looks at the whole library, also when a filter matches one version.
  await page.batch(0, 20, '&q=mini')
  assert.deepEqual(page.labels(), ['Compact', null, 'Full', 'No pictures'])
  page.click()
  assert.deepEqual(page.labels(), [null, null, null, null])
})

test('the checkbox works while localStorage is blocked', async () => {
  const page = await libraryPage(WIKI, { storage: 'blocked' })
  assert.equal(await page.total(), 2)
  page.click()
  assert.equal(await page.total(), 4)
  page.click()
  assert.equal(await page.total(), 2)
})

test('an answer that arrives after the list changed is dropped', async () => {
  const page = await libraryPage(WIKI)
  await page.batch(0, 20)
  let settled = false
  void page.batch(0, 20, '&lang=eng').then(() => (settled = true))
  page.click()
  assert.equal(await page.total(), 4)
  assert.equal(settled, false)
})

test('a catalog that looks different is left to Kiwix, without the checkbox', async () => {
  const feed = '<feed><totalResults>9</totalResults><entry><id>a</id></entry></feed>'
  const page = await libraryPage(WIKI, { feed })
  assert.deepEqual(await page.batch(0, 20), { total: 9, ids: ['a'] })
  assert.equal(page.requests.at(-1), '/catalog/v2/entries?start=0&count=20')
  assert.equal(page.checkbox(), undefined)
})

test('the article viewer is not touched', async () => {
  const article = await libraryPage(WIKI, { article: true })
  assert.equal(article.patched(), false)
  const library = await libraryPage(WIKI)
  assert.equal(library.patched(), true)
})
