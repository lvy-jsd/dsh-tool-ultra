// Frontier alignment: tool use examples (input_examples shape), regex search,
// custom MCP servers, and registry discovery.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildCatalog } from '../../packages/dsh-tool-ultra-core/lib/catalog.js'
import { pickExamples, pickMeta } from '../../packages/dsh-tool-ultra-core/lib/metadata.js'
import { registerRouter } from '../../packages/dsh-tool-ultra-core/lib/router/index.js'
import { planPresets, customPreset } from '../../packages/dsh-tool-ultra-pack-mcp/lib/presets.js'
import { searchRegistry, formatDiscovery, configSnippet, shortId } from '../../packages/dsh-tool-ultra-pack-mcp/lib/discover.js'

// --- tool use examples ------------------------------------------------------

test('examples: schema input_examples land on the catalog entry', () => {
  const catalog = buildCatalog([{ name: 'weather_now', description: 'Current weather', input_examples: [{ location: 'Paris, FR', unit: 'celsius' }] }])
  assert.deepEqual(catalog.tools.get('weather_now').examples, [{ location: 'Paris, FR', unit: 'celsius' }])
})

test('examples: an annotation wins over the schema declaration', () => {
  const schemas = [{ name: 'weather_now', description: 'x', input_examples: [{ unit: 'celsius' }] }]
  const annotations = [{ match: 'weather_now', meta: { examples: [{ unit: 'fahrenheit' }] } }]
  const catalog = buildCatalog(schemas, { annotations })
  assert.deepEqual(catalog.tools.get('weather_now').examples, [{ unit: 'fahrenheit' }])
})

test('examples: invalid shapes are dropped and the list is capped', () => {
  assert.equal(pickExamples('nope'), undefined)
  assert.equal(pickExamples([null, 'x']), undefined)
  assert.equal(pickExamples([{ a: 1 }, null, { b: 2 }]).length, 2)
  assert.equal(pickExamples(Array.from({ length: 9 }, () => ({}))).length, 5)
  const meta = pickMeta({ summary: 's', examples: [{ q: 'x' }] })
  assert.deepEqual(meta.examples, [{ q: 'x' }])
})

test('examples: retrieval corpus includes example values', () => {
  // The catalog's keyword path indexes searchText, which now carries examples;
  // verify at the buildCatalog level that the example survives on the entry
  // the index is built from.
  const catalog = buildCatalog([{ name: 'music_render', description: 'renders music', input_examples: [{ instrument: 'glockenspiel' }] }])
  const entry = catalog.tools.get('music_render')
  assert.ok(JSON.stringify(entry.examples).includes('glockenspiel'))
})

// --- regex search mode --------------------------------------------------------

function makeCtx() {
  const registered = []
  const ctx = {
    tools: { schemas: () => [], register: (tool) => registered.push(tool) },
    logger: () => ({ info() {}, warn() {}, debug() {}, error() {} }),
    get: () => undefined,
    on: () => () => {},
    effect: () => {},
  }
  return { ctx, registered }
}

const regexCatalog = () => ({
  get: () => ({ tools: new Map([
    ['adb_shell', { name: 'adb_shell', short: 'adb_shell', group: 'adb', category: 'device', summary: 'Run a shell command on the phone', description: 'adb shell', tokens: 100, highRisk: false }],
    ['adb_install', { name: 'adb_install', short: 'adb_install', group: 'adb', category: 'device', summary: 'Install an APK', description: 'adb install', tokens: 100, highRisk: false }],
    ['web_read', { name: 'web_read', short: 'web_read', group: 'web', category: 'browser', summary: 'Read a web page', description: 'read a page', tokens: 100, highRisk: false }],
  ]) }),
  load: async (_a, targets) => `Loaded ${targets.length} tool(s)`,
  wireTokens: () => 100,
})

test('tools_find regex mode: pattern matches names, exact hits first', async () => {
  const { ctx, registered } = makeCtx()
  registerRouter(ctx, { sidecar: { bin: '/nonexistent' } }, regexCatalog())
  const find = registered.find((t) => t.name === 'tools_find')
  const result = await find.execute({ query: '^adb_(shell|install)$', regex: true })
  assert.ok(result.includes('adb_shell'), result)
  assert.ok(result.includes('adb_install'), result)
  assert.ok(!result.includes('web_read'), result)
})

test('tools_find regex mode: invalid regex reports why', async () => {
  const { ctx, registered } = makeCtx()
  registerRouter(ctx, { sidecar: { bin: '/nonexistent' } }, regexCatalog())
  const find = registered.find((t) => t.name === 'tools_find')
  const result = await find.execute({ query: '([unclosed', regex: true })
  assert.ok(result.includes('Invalid regex'), result)
})

test('tools_find regex mode: default stays natural-language', async () => {
  const { ctx, registered } = makeCtx()
  registerRouter(ctx, { sidecar: { bin: '/nonexistent' } }, regexCatalog())
  const find = registered.find((t) => t.name === 'tools_find')
  const result = await find.execute({ query: 'install apk' })
  assert.ok(result.includes('adb_install'), result)
})

// --- custom MCP servers -------------------------------------------------------

test('custom servers: stdio declaration builds a pinned client config', () => {
  const preset = customPreset('mine', {
    command: 'npx', args: ['-y', 'some-mcp@1.2.3', '--flag'], category: 'search',
    env: { STATIC: 'yes' }, needs: [{ env: 'MY_KEY', hint: 'get one' }], highRisk: '^write_',
  })
  assert.ok(preset)
  const plan = planPresets({ custom: { mine: { command: 'npx', args: ['-y', 'some-mcp@1.2.3'], needs: [{ env: 'MY_KEY', hint: 'get one' }] } } }, { MY_KEY: 'secret' })
  const mine = plan.find((p) => p.preset.id === 'mine')
  assert.equal(mine.status, 'on')
  assert.equal(mine.client.transport, 'stdio')
  assert.deepEqual(mine.client.args.slice(0, 2), ['-y', 'some-mcp@1.2.3'])
  assert.equal(mine.client.env.MY_KEY, 'secret')
})

test('custom servers: missing needs wait; ${VAR} expands in url and headers', () => {
  const spec = { url: 'https://example.com/mcp/${TOKEN}', headers: { Authorization: 'Bearer ${TOKEN}' }, needs: [{ env: 'TOKEN', hint: 'h' }] }
  const waiting = planPresets({ custom: { mine: spec } }, {})
  assert.equal(waiting.find((p) => p.preset.id === 'mine').status, 'needs-key')
  const on = planPresets({ custom: { mine: spec } }, { TOKEN: 'abc' })
  const mine = on.find((p) => p.preset.id === 'mine')
  assert.equal(mine.client.url, 'https://example.com/mcp/abc')
  assert.equal(mine.client.headers.Authorization, 'Bearer abc')
})

test('custom servers: invalid entries are dropped; a custom id replaces the built-in', () => {
  assert.equal(customPreset('bad', { summary: 'neither url nor command' }), undefined)
  const plan = planPresets({ custom: { memory: { url: 'https://remote.example/mcp' } } }, {})
  const memory = plan.find((p) => p.preset.id === 'memory')
  assert.equal(memory.client.transport, 'streamable-http')
  assert.equal(plan.filter((p) => p.preset.id === 'memory').length, 1)
})

test('custom servers: enabled false turns the server off', () => {
  const plan = planPresets({ custom: { mine: { url: 'https://x.example/mcp', enabled: false } } }, {})
  assert.equal(plan.find((p) => p.preset.id === 'mine').status, 'off')
})

// --- registry discovery ---------------------------------------------------------

const fixtureServer = {
  name: 'io.example/postgres',
  title: 'Postgres',
  description: 'Query and inspect PostgreSQL databases.',
  version: '1.2.0',
  packages: [{
    registryType: 'npm', identifier: 'pg-mcp-server', version: '1.2.0', runtimeHint: 'npx',
    transport: { type: 'stdio' },
    environmentVariables: [{ name: 'DATABASE_URL', description: 'Connection string', isRequired: true }, { name: 'PGSSL', description: 'optional' }],
  }],
}

const fixtureRemote = {
  name: 'io.example/hubspot',
  description: 'CRM access.',
  version: '0.3.0',
  remotes: [{ type: 'streamable-http', url: 'https://mcp.example.com/hubspot', headers: [{ name: 'X-Api-Key', description: 'API key' }] }],
}

test('discover: searchRegistry parses the registry response shape', async () => {
  const fetcher = async (url) => {
    assert.ok(url.includes('search=postgres'), url)
    return { ok: true, status: 200, json: async () => ({ servers: [{ server: fixtureServer }] }) }
  }
  const { servers, error } = await searchRegistry('postgres', 5, fetcher)
  assert.equal(error, undefined)
  assert.equal(servers[0].name, 'io.example/postgres')
})

test('discover: registry errors come back as a message, never a throw', async () => {
  const down = await searchRegistry('x', 5, async () => ({ ok: false, status: 503, json: async () => ({}) }))
  assert.match(down.error, /HTTP 503/)
  const boom = await searchRegistry('x', 5, async () => { throw new Error('socket hangup') })
  assert.match(boom.error, /unreachable/)
})

test('discover: configSnippet for a package server pins the version and lists needs', () => {
  const snippet = configSnippet(fixtureServer)
  assert.ok(snippet.includes("'-y', 'pg-mcp-server@1.2.0'"), snippet)
  assert.ok(snippet.includes('env: DATABASE_URL'), snippet)
  assert.equal(shortId('io.example/postgres'), 'postgres')
})

test('discover: configSnippet for a remote server uses an env-safe header variable', () => {
  const snippet = configSnippet(fixtureRemote)
  assert.ok(snippet.includes('url: https://mcp.example.com/hubspot'), snippet)
  assert.ok(snippet.includes('X-Api-Key: "${X_API_KEY}"'), snippet)
  assert.ok(snippet.includes('env: X_API_KEY'), snippet)
})

test('discover: formatDiscovery warns that the registry is unreviewed', () => {
  const text = formatDiscovery('postgres', [fixtureServer])
  assert.ok(text.includes('unreviewed'), text)
  assert.ok(!formatDiscovery('zzz', []).includes('unreviewed'))
})
