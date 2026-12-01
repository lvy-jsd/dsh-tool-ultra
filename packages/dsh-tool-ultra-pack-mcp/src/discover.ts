// Discovery against the official MCP registry (registry.modelcontextprotocol.io).
//
// The registry answers "what exists": 60k+ servers with a reverse-DNS name,
// a description, and either a remote endpoint or a package plus the
// environment it needs. It is deliberately unopinionated — no reviews, no
// ratings — so this module presents what it says and generates a config
// snippet for the user to review, rather than installing anything itself.
// Running an arbitrary server is a decision for the user, not the model.

export const REGISTRY_API = 'https://registry.modelcontextprotocol.io/v0.1/servers'

export interface RegistryPackage {
  registryType?: string
  identifier?: string
  version?: string
  runtimeHint?: string
  transport?: { type?: string }
  runtimeArguments?: { type?: string; value?: string }[]
  environmentVariables?: { name?: string; description?: string; isRequired?: boolean }[]
}

export interface RegistryRemote {
  type?: string
  url?: string
  headers?: { name?: string; description?: string; isRequired?: boolean }[]
}

export interface RegistryServer {
  name: string
  title?: string
  description?: string
  version?: string
  websiteUrl?: string
  repository?: { url?: string }
  remotes?: RegistryRemote[]
  packages?: RegistryPackage[]
}

export interface RegistryResponse {
  servers?: { server: RegistryServer; _meta?: unknown }[]
  metadata?: { nextCursor?: string; count?: number }
}

type Fetcher = (url: string) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>

/** Search the registry. Errors come back as a message string, never a throw. */
export async function searchRegistry(query: string, limit = 8, fetcher?: Fetcher): Promise<{ servers?: RegistryServer[]; error?: string }> {
  const fetchImpl = fetcher ?? (globalThis.fetch as unknown as Fetcher | undefined)
  if (!fetchImpl) return { error: 'no fetch implementation available' }
  const url = `${REGISTRY_API}?search=${encodeURIComponent(query)}&limit=${Math.max(1, Math.min(limit, 30))}`
  try {
    const response = await fetchImpl(url)
    if (!response.ok) return { error: `registry answered HTTP ${response.status}` }
    const data = (await response.json()) as RegistryResponse
    return { servers: (data.servers ?? []).map((entry) => entry.server).filter((s) => s?.name) }
  } catch (error) {
    return { error: `registry unreachable: ${(error as Error).message}` }
  }
}

function firstLine(text: string | undefined, max = 110): string {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

/** The short id a custom server gets in this pack: the part after the namespace slash. */
export function shortId(name: string): string {
  const short = name.split('/').pop() ?? name
  return short.replace(/[^a-z0-9-]/gi, '-').toLowerCase()
}

/**
 * A ready-to-review YAML snippet in the pack's `custom` shape. Secrets are
 * never inlined: required environment variables become `${VAR}` references
 * plus a needs entry that says what the variable is for.
 */
export function configSnippet(server: RegistryServer): string {
  const id = shortId(server.name)
  const lines = [`# ${server.name}${server.version ? `@${server.version}` : ''}`, `${id}:`]
  const remote = server.remotes?.find((r) => r.url)
  const pkg = server.packages?.[0]
  const needs: { env: string; hint: string }[] = []
  if (remote) {
    lines.push(`  url: ${remote.url}`)
    const headers: string[] = []
    for (const header of remote.headers ?? []) {
      if (!header.name) continue
      // Header names carry dashes, which env vars cannot; substitute a safe name.
      const variable = header.name.replace(/-/g, '_').toUpperCase()
      needs.push({ env: variable, hint: firstLine(header.description, 80) || `value of the ${header.name} header` })
      headers.push(`${header.name}: "\${${variable}}"`)
    }
    if (headers.length) lines.push(`  headers: { ${headers.join(', ')} }`)
  } else if (pkg?.identifier) {
    const version = pkg.version ? `@${pkg.version}` : ''
    const positional = (pkg.runtimeArguments ?? []).filter((a) => a.type === 'positional' && a.value).map((a) => `'${a.value}'`)
    const hint = pkg.runtimeHint ?? 'npx'
    lines.push(`  command: ${hint === 'npx' ? 'npx' : hint}`)
    lines.push(`  args: [${hint === 'npx' ? `'-y', ` : ''}'${pkg.identifier}${version}'${positional.length ? `, ${positional.join(', ')}` : ''}]`)
    for (const variable of pkg.environmentVariables ?? []) {
      if (!variable.name) continue
      if (variable.isRequired) needs.push({ env: variable.name, hint: firstLine(variable.description, 80) || `required by ${server.name}` })
    }
  } else {
    lines.push(`  # no remote endpoint or package is declared; read ${server.websiteUrl ?? server.repository?.url ?? 'the server page'}`)
  }
  if (needs.length) {
    lines.push('  needs:')
    for (const need of needs) lines.push(`    - { env: ${need.env}, hint: "${need.hint.replace(/"/g, '\\"')}" }`)
  }
  return lines.join('\n')
}

/** One server as a numbered discovery entry: what it is, how it runs, what it needs. */
export function formatServer(server: RegistryServer, index: number): string {
  const remote = server.remotes?.find((r) => r.url)
  const pkg = server.packages?.[0]
  const how = remote ? `remote ${remote.type ?? 'http'}` : pkg?.identifier ? `${pkg.registryType ?? 'package'} ${pkg.identifier}${pkg.version ? `@${pkg.version}` : ''}` : 'no declared endpoint'
  const required = (pkg?.environmentVariables ?? []).filter((v) => v.isRequired && v.name).map((v) => v.name)
  const requiredHeaders = (remote?.headers ?? []).filter((h) => h.name).map((h) => h.name!)
  const needs = [...required, ...requiredHeaders]
  const lines = [
    `${index}. ${server.title ?? server.name} — ${server.name}${server.version ? `@${server.version}` : ''}`,
    `   ${firstLine(server.description)}`,
    `   runs as: ${how}${needs.length ? ` · needs ${needs.join(', ')}` : ''}`,
    '   add under tool-ultra-pack-mcp custom:',
    ...configSnippet(server).split('\n').map((line) => `     ${line}`),
  ]
  return lines.join('\n')
}

/** The model-facing discovery answer. */
export function formatDiscovery(query: string, servers: RegistryServer[]): string {
  if (!servers.length) return `No MCP servers matched "${query}" in the official registry. Try different words.`
  const header = [
    `${servers.length} MCP server(s) from the official registry (registry.modelcontextprotocol.io):`,
    '',
    'The registry is unreviewed metadata: check the repository before adding a server.',
    'Review the snippet, paste it into the pack config under custom:, and restart.',
    '',
  ].join('\n')
  return `${header}${servers.map((s, i) => formatServer(s, i + 1)).join('\n\n')}`
}
