import * as assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'

// Source-level guards for layout defects. They pin the fixes in place; they are not
// a substitute for a pointer and touch test in a browser.
const read = (path: string) => readFile(new URL(`../../inertia/${path}`, import.meta.url), 'utf8')
const tiles = await read('components/dashboard/DashboardTiles.tsx')
const widgets = await read('components/dashboard/HeaderWidgets.tsx')
const home = await read('pages/home.tsx')
const sidebar = await read('components/StyledSidebar.tsx')

test('Grid labels the main list only when a visible pinned row precedes it', () => {
  assert.match(home, /const pinnedRow = pinnedItems\.length > 0/)
  assert.match(
    home,
    /\{pinnedRow && \(\s*<div className="col-span-full">\s*<SectionHeading title="All apps"/
  )
})

test('mobile navigation has a name and exposes the open state of its dialog', () => {
  assert.match(
    sidebar,
    /<button[^>]*aria-label="Open navigation"[^>]*aria-expanded=\{sidebarOpen\}/
  )
  assert.match(sidebar, /<Dialog open=\{sidebarOpen\}/)
})

test('Launcher: link edit and remove controls do not share a corner with the pin', () => {
  // Launcher ("app") tiles pin at the top right, so link controls go top left there.
  assert.match(tiles, /variant === 'app' \? 'left-1 top-1' : 'right-2 top-2'/)
  // The pin group: Launcher top right, slim tiles right centre, other tiles bottom right.
  assert.match(tiles, /variant === 'app'\s*\? 'right-1 top-1'\s*: variant === 'slim'/)
})

test('"Needs internet" is shown independently of the "Start here" badge', () => {
  // The old Badges returned early for a highlighted tile and hid the offline reason.
  assert.doesNotMatch(tiles, /if \(item\.highlight\) \{\s*return/)
  const badges = tiles.match(/function Badges\([\s\S]*?\n\}\n/)?.[0]
  assert.ok(badges, 'Badges must exist')
  assert.match(badges, /showsStartHere\(item\) && \(/)
  assert.match(badges, /showsNeedsInternet\(item, offline\) && \(/)
  // Slim tiles (Grouped "Manage this NOMAD") show both in line with the name.
  assert.match(
    tiles,
    /showsNeedsInternet\(item, actions\.offline\) && \(\s*<span className=\{needsInternetClass\}>/
  )
  // The reason comes from the tile and the connection, never from widget visibility.
  assert.doesNotMatch(tiles, /prefs\.widgets|widgets\.internet/)
})

test('pin and reorder controls are disabled until the saved settings have loaded', () => {
  assert.match(tiles, /disabled=\{!actions\.canEdit\}/)
  assert.match(tiles, /disabled=\{actions\.isFirst \|\| !actions\.canEdit\}/)
  assert.match(tiles, /disabled=\{actions\.isLast \|\| !actions\.canEdit\}/)
  assert.equal(
    widgets.match(/disabled=\{!canEdit/g)?.length,
    5,
    'four menu controls and the clock format'
  )
})

test('the clock no longer promises a time zone setting that does not exist', () => {
  assert.doesNotMatch(widgets, /is coming|coming soon|coming in/i)
})
