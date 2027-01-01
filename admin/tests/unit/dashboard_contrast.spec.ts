import * as assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'

// Day Ops and Night Ops token pairs used by the GUI 2.0 dashboard. Calculated from the
// tokens in app.css; this is not a browser or axe run.
const read = (path: string) => readFile(new URL(`../../inertia/${path}`, import.meta.url), 'utf8')
const css = await read('css/app.css')
const tiles = await read('components/dashboard/DashboardTiles.tsx')
const widgets = await read('components/dashboard/HeaderWidgets.tsx')
const header = await read('components/dashboard/DashboardHeader.tsx')
const sidebar = await read('components/dashboard/DashboardSidebar.tsx')
const themeToggle = await read('components/ThemeToggle.tsx')

const dayBlock = css.match(/@theme\s*\{(?<tokens>[\s\S]*?)\n\}/)?.groups?.tokens
const nightBlock = css.match(/\[data-theme="dark"\]\s*\{(?<tokens>[\s\S]*?)\n\}/)?.groups?.tokens
if (!dayBlock || !nightBlock) throw new Error('both theme token blocks must exist')

type Theme = 'day' | 'night'

function token(theme: Theme, name: string): string {
  const pattern = new RegExp(`--color-${name}:\\s*(#[0-9a-f]{6})`, 'i')
  // Night Ops only overrides some tokens; the rest fall through to the Day value.
  const value =
    (theme === 'night' ? nightBlock!.match(pattern)?.[1] : undefined) ??
    dayBlock!.match(pattern)?.[1]
  assert.ok(value, `--color-${name} must be defined`)
  return value
}

const channels = (hex: string) =>
  hex
    .slice(1)
    .match(/.{2}/g)!
    .map((c) => Number.parseInt(c, 16))

function luminance(rgb: number[]) {
  const [r, g, b] = rgb
    .map((c) => c / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return r * 0.2126 + g * 0.7152 + b * 0.0722
}

function contrast(foreground: number[], background: number[]) {
  const [lighter, darker] = [luminance(foreground), luminance(background)].sort((a, b) => b - a)
  return (lighter + 0.05) / (darker + 0.05)
}

/** `alpha` of `top` painted over `bottom`. */
const over = (top: number[], bottom: number[], alpha: number) =>
  top.map((c, i) => Math.round(c * alpha + bottom[i] * (1 - alpha)))

function assertReadable(theme: Theme, what: string, foreground: number[], background: number[]) {
  const ratio = contrast(foreground, background)
  assert.ok(ratio >= 4.5, `${theme}: ${what} is ${ratio.toFixed(2)}:1, needs 4.5:1`)
}

for (const theme of ['day', 'night'] as const) {
  const t = (name: string) => channels(token(theme, name))

  test(`${theme}: both Add a link variants and the footer theme label are readable on sand`, () => {
    const addLink = tiles.slice(
      tiles.indexOf('export function AddLinkTile'),
      tiles.indexOf('export function SectionHeading')
    )
    const buttons = [...(addLink + themeToggle).matchAll(/<button\b[^]*?className="([^"]+)"/g)]
    assert.equal(buttons.length, 3)
    for (const [, classes] of buttons) {
      const color = classes.match(/\btext-((?:desert-|text-)[\w-]+)(?=\s|$)/)?.[1]
      assert.ok(color, 'expected a theme text token')
      assertReadable(theme, color, t(color), t('desert-sand'))
    }
  })

  test(`${theme}: accent badges (download count, Start here) are readable`, () => {
    assertReadable(
      theme,
      'badge text on the accent badge',
      t('badge-accent-text'),
      t('badge-accent')
    )
    assertReadable(theme, 'white on the failed-downloads badge', [255, 255, 255], t('desert-red'))
  })

  test(`${theme}: the offline reason is readable wherever it appears`, () => {
    const orange = t('desert-orange-foreground')
    assertReadable(theme, '"Needs internet" chip on sand', orange, t('desert-sand'))
    assertReadable(theme, 'sidebar "Not connected" on a panel', orange, t('surface-primary'))
    // The offline Internet button: 10% orange painted over the sand button.
    const tinted = over(t('desert-orange'), t('desert-sand'), 0.1)
    assertReadable(theme, 'offline Internet button label', orange, tinted)
  })

  test(`${theme}: header details, menu headings and section headings are readable`, () => {
    assertReadable(
      theme,
      'host name and version on the header',
      t('desert-stone-dark'),
      t('header')
    )
    assertReadable(theme, 'Widgets menu headings', t('text-secondary'), t('surface-elevated'))
    assertReadable(theme, 'section headings on the page', t('desert-stone-dark'), t('desert-sand'))
  })
}

test('the dashboard uses the checked pairs, not the ones that failed', () => {
  // White text on the plain orange-light fill failed in both themes.
  for (const [name, source] of Object.entries({ tiles, widgets, header, sidebar })) {
    assert.doesNotMatch(source, /bg-desert-orange-light[^'"`]*text-white/, `${name}: orange badge`)
    // orange-dark is the same as orange in Night Ops and fails as text there.
    assert.doesNotMatch(source, /text-desert-orange-dark/, `${name}: orange text`)
  }
  assert.match(tiles, /bg-badge-accent px-2 py-0\.5 text-\[11px\] font-bold text-badge-accent-text/)
  assert.match(
    tiles,
    /bg-desert-sand px-2 py-0\.5 text-\[11px\] font-semibold text-desert-orange-foreground/
  )
  assert.match(widgets, /'bg-badge-accent text-badge-accent-text'/)
  assert.match(widgets, /const h5Class =\s*'[^']*text-text-secondary'/)
  assert.match(header, /<small className="[^"]*text-desert-stone-dark"/)
})
