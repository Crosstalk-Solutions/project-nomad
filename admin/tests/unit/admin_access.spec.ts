import * as assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import ts from 'typescript'

import { ROUTE_ACCESS, SETTING_ACCESS } from '../../constants/admin_access.js'
import { SETTINGS_KEYS } from '../../constants/kv_store.js'

/**
 * Coverage tests for constants/admin_access.ts. They check that the classification is
 * complete and current. They do not check that anything is enforced: nothing is yet.
 *
 * The routes are read from the source of start/routes.ts rather than from a booted
 * router, so the test needs no database, Redis or Docker. To keep that honest, the
 * reader refuses any way of registering a route that it does not understand.
 */

/** Routes added by `transmit.registerRoutes()` (@adonisjs/transmit, src/transmit.js). */
const TRANSMIT_ROUTES = [
  'GET /__transmit/events',
  'POST /__transmit/subscribe',
  'POST /__transmit/unsubscribe',
]

const VERBS = new Set(['get', 'post', 'put', 'patch', 'delete'])

function isRouterCall(node: ts.Node, method?: string): node is ts.CallExpression {
  return (
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    ts.isIdentifier(node.expression.expression) &&
    node.expression.expression.text === 'router' &&
    (method === undefined || node.expression.name.text === method)
  )
}

/** The combined `.prefix()` of every `router.group()` a route is registered inside. */
function groupPrefix(node: ts.Node, problems: string[]): string {
  let prefix = ''
  for (let current = node.parent; current; current = current.parent) {
    if (!isRouterCall(current, 'group')) continue
    // Walk the chain hanging off the group call: router.group(...).prefix('/x').use(...)
    let link: ts.Node = current
    while (ts.isPropertyAccessExpression(link.parent) && ts.isCallExpression(link.parent.parent)) {
      const call = link.parent.parent
      if (link.parent.name.text === 'prefix') {
        const [arg] = call.arguments
        if (arg && ts.isStringLiteralLike(arg))
          prefix = '/' + arg.text.replace(/^\/+|\/+$/g, '') + prefix
        else
          problems.push(`a group prefix that is not a plain string: ${call.getText().slice(0, 80)}`)
      }
      link = call
    }
  }
  return prefix
}

function readRoutes(source: string): { routes: string[]; problems: string[] } {
  const file = ts.createSourceFile('routes.ts', source, ts.ScriptTarget.Latest, true)
  const routes: string[] = []
  const problems: string[] = []

  const visit = (node: ts.Node) => {
    if (isRouterCall(node)) {
      const method = (node.expression as ts.PropertyAccessExpression).name.text
      if (VERBS.has(method) || method === 'on') {
        const [path] = node.arguments
        if (path && ts.isStringLiteralLike(path)) {
          const tail = path.text.replace(/^\/+|\/+$/g, '')
          const full = groupPrefix(node, problems) + (tail ? '/' + tail : '')
          // router.on(path) only ever renders or redirects, which answers GET
          routes.push(`${method === 'on' ? 'GET' : method.toUpperCase()} ${full || '/'}`)
        } else {
          problems.push(`a route path that is not a plain string: ${node.getText().slice(0, 80)}`)
        }
      } else if (method !== 'group') {
        problems.push(`router.${method}(): teach tests/unit/admin_access.spec.ts to read it`)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(file)

  if (/transmit\.registerRoutes\(\)/.test(source)) routes.push(...TRANSMIT_ROUTES)
  return { routes, problems }
}

const routesSource = readFileSync(new URL('../../start/routes.ts', import.meta.url), 'utf8')
const registered = readRoutes(routesSource)
const ACCESS = ['PUBLIC', 'USE', 'ADMIN']

test('the route reader understands every registration in start/routes.ts', () => {
  assert.deepEqual(registered.problems, [])
  assert.ok(registered.routes.length > 150, 'expected to find the full route list')
  assert.equal(
    new Set(registered.routes).size,
    registered.routes.length,
    'a route is registered twice'
  )
})

test('every registered route has an access class', () => {
  const missing = registered.routes.filter((route) => !(route in ROUTE_ACCESS))
  assert.deepEqual(
    missing,
    [],
    'Add these routes to ROUTE_ACCESS in constants/admin_access.ts, as PUBLIC, USE or ADMIN'
  )
})

test('no access class is left behind for a route that no longer exists', () => {
  const known = new Set(registered.routes)
  assert.deepEqual(
    Object.keys(ROUTE_ACCESS).filter((route) => !known.has(route)),
    []
  )
})

test('route classes are valid, and only the settings endpoints are decided per key', () => {
  for (const [route, entry] of Object.entries(ROUTE_ACCESS)) {
    assert.ok([...ACCESS, 'PER_SETTING'].includes(entry.access), `${route}: ${entry.access}`)
  }
  assert.deepEqual(
    Object.keys(ROUTE_ACCESS)
      .filter((route) => ROUTE_ACCESS[route].access === 'PER_SETTING')
      .sort(),
    ['GET /api/system/settings', 'PATCH /api/system/settings']
  )
})

test('every key the settings endpoints accept has an access class, and no others do', () => {
  assert.deepEqual(Object.keys(SETTING_ACCESS).sort(), [...SETTINGS_KEYS].sort())
  for (const [key, entry] of Object.entries(SETTING_ACCESS)) {
    assert.ok(ACCESS.includes(entry.read), `${key} read: ${entry.read}`)
    assert.ok(ACCESS.includes(entry.write), `${key} write: ${entry.write}`)
  }
})

test('a setting is never easier to change than to read', () => {
  const rank = { PUBLIC: 0, USE: 1, ADMIN: 2 }
  for (const [key, entry] of Object.entries(SETTING_ACCESS)) {
    assert.ok(rank[entry.write] >= rank[entry.read], key)
  }
})

test('the reader finds routes in groups, nested groups, and outside them', () => {
  const { routes, problems } = readRoutes(`
    router.get('/', [Home, 'index'])
    router.on('/old').redirectToPath('/new')
    documented(router.post('/api/flat', [A, 'b']), { summary: 'x' })
    router
      .group(() => {
        router.get('/', [A, 'list'])
        documented(router.delete('/:id', [A, 'remove']).where('id', /^\\d+$/), {})
        router.group(() => {
          router.patch('/deep', [A, 'deep'])
        }).prefix('inner')
      })
      .prefix('/api/things')
  `)
  assert.deepEqual(problems, [])
  assert.deepEqual(routes, [
    'GET /',
    'GET /old',
    'POST /api/flat',
    'GET /api/things',
    'DELETE /api/things/:id',
    'PATCH /api/things/inner/deep',
  ])
})

test('an unclassified new route, and a registration the reader cannot follow, are both caught', () => {
  const added = readRoutes(routesSource + `\nrouter.post('/api/system/new-thing', [X, 'y'])\n`)
  assert.deepEqual(
    added.routes.filter((route) => !(route in ROUTE_ACCESS)),
    ['POST /api/system/new-thing']
  )

  assert.equal(readRoutes(`router.resource('posts', PostsController)`).problems.length, 1)
  assert.equal(readRoutes(`router.any('/x', handler)`).problems.length, 1)
  assert.equal(readRoutes(`router.get(somePath, handler)`).problems.length, 1)
  assert.equal(
    readRoutes(`router.group(() => { router.get('/a', h) }).prefix(base)`).problems.length,
    1
  )
})
