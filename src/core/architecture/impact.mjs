// Copyright (c) 2026 Slatebox LLC and Slatebox contributors. MIT License (LICENSE at the repository root).
// Moved out of enterprise/ and relicensed to MIT by Slatebox LLC on 2026-11-30, so the
// architecture GitHub Action (Slatebox/architecture-action) can use it.
//
// What a change does to a repository's architecture, between the base's model and the head's
// (model.mjs buildModel, diffModels), with no model call:
//   - impactOf / impactMermaid: the modules a change adds, changes or removes, the modules that
//     depend on them, and the import lines it adds or drops (a Mermaid flowchart LR).
//   - systemImpact / systemMermaid: the running system: ways in (ingress), services and
//     functions, data stores, queues and outside services, and the connections between them, as
//     compose, Kubernetes, Helm, Terraform and serverless files describe them.
// Paths and names only, never file bodies. Browser-safe and Node-safe: no I/O.
import { idNamer, quoted } from '../mermaid/text.mjs'

export const COMMENT_NODES = 40

/** What a pull request changes, between the base's model and the head's. */
export function impactOf(baseModel, headModel, delta, changedPaths) {
  const changed = new Set(changedPaths)
  const all = new Map([...baseModel.modules, ...headModel.modules].map((m) => [m.key, m]))
  const added = new Set(delta.added.modules.map((m) => m.key))
  const removed = new Set(delta.removed.modules.map((m) => m.key))
  const touched = new Set()
  for (const m of all.values()) if (!added.has(m.key) && !removed.has(m.key) && m.files.some((f) => changed.has(f))) touched.add(m.key)
  const hit = new Set([...touched, ...added, ...removed])
  const blast = new Set()
  for (const e of baseModel.moduleEdges) if (hit.has(e.to) && !hit.has(e.from)) blast.add(e.from)
  const shown = new Set([...hit, ...blast])
  const addedEdges = new Set(delta.added.moduleEdges.map((e) => `${e.from}->${e.to}`))
  const edges = [
    ...headModel.moduleEdges.filter((e) => shown.has(e.from) && shown.has(e.to)).map((e) => ({ ...e, change: addedEdges.has(`${e.from}->${e.to}`) ? 'added' : 'kept' })),
    ...delta.removed.moduleEdges.filter((e) => shown.has(e.from) && shown.has(e.to)).map((e) => ({ ...e, change: 'removed' })),
  ]
  const kindOf = (key) => (added.has(key) ? 'added' : removed.has(key) ? 'removed' : touched.has(key) ? 'touched' : 'blast')
  return {
    modules: [...shown].sort().map((key) => ({ key, name: all.get(key)?.name ?? key, kind: kindOf(key) })),
    edges,
    endpoints: { added: delta.added.endpoints, removed: delta.removed.endpoints },
    services: { added: delta.added.services, removed: delta.removed.services },
    counts: {
      added: added.size, touched: touched.size, removed: removed.size, blast: blast.size,
      newEdges: delta.added.moduleEdges.length, droppedEdges: delta.removed.moduleEdges.length,
      endpointsAdded: delta.added.endpoints.length, endpointsRemoved: delta.removed.endpoints.length,
      servicesChanged: delta.added.services.length + delta.removed.services.length,
    },
    empty: delta.empty,
  }
}

export const KIND_WORD = Object.freeze({ added: 'added', touched: 'changed', removed: 'removed', blast: 'depends on a change' })

const MERMAID_CLASS = { added: 'fill:#dcfce7,stroke:#16a34a,color:#0f172a', touched: 'fill:#fef3c7,stroke:#d97706,color:#0f172a', removed: 'fill:#fee2e2,stroke:#dc2626,color:#0f172a', blast: 'fill:#f1f5f9,stroke:#94a3b8,color:#0f172a' }

/** The modules' Mermaid: flowchart LR, at most 40 nodes (modules that only depend on a change go first). */
export function impactMermaid(impact) {
  let modules = impact.modules
  let dropped = 0
  if (modules.length > COMMENT_NODES) {
    const order = { added: 0, removed: 1, touched: 2, blast: 3 }
    const kept = [...modules].sort((a, b) => order[a.kind] - order[b.kind] || (a.key < b.key ? -1 : 1)).slice(0, COMMENT_NODES)
    dropped = modules.length - kept.length
    modules = kept
  }
  const shown = new Set(modules.map((m) => m.key))
  // Names from the module's folder (mod:<repo>:packages/api -> packages_api), unique.
  const named = idNamer('m')
  const nameOf = new Map(modules.map((m) => [m.key, named(m.key.slice(m.key.lastIndexOf(':') + 1))]))
  const out = ['flowchart LR']
  for (const m of modules) out.push(`  ${nameOf.get(m.key)}[${quoted(`${m.name} (${KIND_WORD[m.kind]})`)}]:::${m.kind}`)
  for (const e of impact.edges) {
    if (!shown.has(e.from) || !shown.has(e.to)) continue
    const link = e.change === 'added' ? '==>' : e.change === 'removed' ? '-.->' : '-->'
    out.push(`  ${nameOf.get(e.from)} ${link}${e.change === 'removed' ? `|${quoted('dropped')}|` : ''} ${nameOf.get(e.to)}`)
  }
  for (const [kind, style] of Object.entries(MERMAID_CLASS)) if (modules.some((m) => m.kind === kind)) out.push(`  classDef ${kind} ${style}`)
  return { text: out.join('\n'), dropped }
}

// The running system. Each service's group: what a reviewer reads it as.
export const GROUPS = Object.freeze({ ingress: 'ingress', service: 'services', function: 'services', store: 'datastores', queue: 'queues', external: 'external' })
export const GROUP_WORDS = Object.freeze({ ingress: 'Ways in', services: 'Services', datastores: 'Data stores', queues: 'Queues', external: 'Outside services' })
const groupOf = (kind) => GROUPS[kind] ?? 'services'
// What about a service, when it changes, a reviewer should see.
const SERVICE_FIELDS = ['kind', 'image', 'provider', 'label']
const edgeKey = (e) => `${e.from}->${e.to}`

/**
 * What a change does to the running system. → {
 *   services: [{ key, name, kind, group, source, change: added|removed|changed|kept, was?: { field: before } }],
 *   edges: [{ from, to, protocol, change: added|removed|changed|kept, was? }],
 *   counts: { added, removed, changed, edgesAdded, edgesRemoved, edgesChanged, byGroup: { [group]: { added, removed, changed } } },
 *   empty }
 * Kept services and connections are those next to a change (the context a reviewer needs).
 */
export function systemImpact(baseModel, headModel) {
  const before = new Map((baseModel?.services || []).map((s) => [s.key, s]))
  const after = new Map((headModel?.services || []).map((s) => [s.key, s]))
  const status = new Map()
  const was = new Map()
  for (const [key, s] of after) {
    const old = before.get(key)
    if (!old) status.set(key, 'added')
    else {
      const diff = Object.fromEntries(SERVICE_FIELDS.filter((f) => (old[f] ?? null) !== (s[f] ?? null)).map((f) => [f, old[f] ?? null]))
      status.set(key, Object.keys(diff).length ? 'changed' : 'kept')
      if (Object.keys(diff).length) was.set(key, diff)
    }
  }
  for (const key of before.keys()) if (!after.has(key)) status.set(key, 'removed')

  const beforeEdges = new Map((baseModel?.serviceEdges || []).map((e) => [edgeKey(e), e]))
  const afterEdges = new Map((headModel?.serviceEdges || []).map((e) => [edgeKey(e), e]))
  const edges = []
  for (const [id, e] of afterEdges) {
    const old = beforeEdges.get(id)
    if (!old) edges.push({ from: e.from, to: e.to, protocol: e.protocol ?? null, change: 'added' })
    else if ((old.protocol ?? null) !== (e.protocol ?? null)) edges.push({ from: e.from, to: e.to, protocol: e.protocol ?? null, change: 'changed', was: { protocol: old.protocol ?? null } })
    else edges.push({ from: e.from, to: e.to, protocol: e.protocol ?? null, change: 'kept' })
  }
  for (const [id, e] of beforeEdges) if (!afterEdges.has(id)) edges.push({ from: e.from, to: e.to, protocol: e.protocol ?? null, change: 'removed' })

  // A changed connection makes both its ends worth showing; a kept one only if it touches a change.
  const hit = new Set([...status].filter(([, s]) => s !== 'kept').map(([k]) => k))
  for (const e of edges) if (e.change !== 'kept') {
    hit.add(e.from)
    hit.add(e.to)
  }
  // Their neighbors on kept connections come along, as context.
  const shown = new Set(hit)
  for (const e of edges) if (e.change === 'kept' && (hit.has(e.from) || hit.has(e.to))) {
    shown.add(e.from)
    shown.add(e.to)
  }
  const services = [...shown].filter((k) => status.has(k)).sort().map((key) => {
    const s = after.get(key) ?? before.get(key)
    return { key, name: s.label || s.name, kind: s.kind, group: groupOf(s.kind), source: s.source, change: status.get(key), ...(was.has(key) && { was: was.get(key) }) }
  })
  const visible = new Set(services.map((s) => s.key))
  const shownEdges = edges.filter((e) => visible.has(e.from) && visible.has(e.to) && (e.change !== 'kept' || hit.has(e.from) || hit.has(e.to)))
    .sort((a, b) => (edgeKey(a) < edgeKey(b) ? -1 : edgeKey(a) > edgeKey(b) ? 1 : 0))

  const byGroup = {}
  for (const s of services) {
    if (s.change === 'kept') continue
    byGroup[s.group] ??= { added: 0, removed: 0, changed: 0 }
    byGroup[s.group][s.change] += 1
  }
  const count = (list, change) => list.filter((x) => x.change === change).length
  const counts = {
    added: count(services, 'added'), removed: count(services, 'removed'), changed: count(services, 'changed'),
    edgesAdded: count(edges, 'added'), edgesRemoved: count(edges, 'removed'), edgesChanged: count(edges, 'changed'),
    byGroup,
  }
  const empty = !counts.added && !counts.removed && !counts.changed && !counts.edgesAdded && !counts.edgesRemoved && !counts.edgesChanged
  return { services, edges: shownEdges, counts, empty }
}

// Fills are light, so each class sets dark text: GitHub's dark theme would otherwise draw light text on them.
// Mermaid shapes by kind: a way in is a flag, a store a cylinder, a queue a parallelogram,
// something outside a hexagon, a service or function a rounded box.
const SHAPE = {
  ingress: (label) => `>${label}]`,
  store: (label) => `[(${label})]`,
  queue: (label) => `[/${label}/]`,
  external: (label) => `{{${label}}}`,
  service: (label) => `(${label})`,
  function: (label) => `(${label})`,
}
const SYSTEM_CLASS = { added: 'fill:#dcfce7,stroke:#16a34a,color:#0f172a', removed: 'fill:#fee2e2,stroke:#dc2626,stroke-dasharray:4 3,color:#0f172a', changed: 'fill:#fef3c7,stroke:#d97706,color:#0f172a', kept: 'fill:#f8fafc,stroke:#94a3b8,color:#0f172a' }
const CHANGE_WORD = { added: 'added', removed: 'removed', changed: 'changed', kept: null }

/**
 * The system's Mermaid: flowchart LR, one subgraph per group (ways in, services, queues, data
 * stores, outside services), at most 40 nodes (changes first). → { text, dropped }
 */
export function systemMermaid(system, { maxNodes = COMMENT_NODES } = {}) {
  let services = system.services
  let dropped = 0
  if (services.length > maxNodes) {
    const order = { added: 0, removed: 1, changed: 2, kept: 3 }
    services = [...services].sort((a, b) => order[a.change] - order[b.change] || (a.key < b.key ? -1 : 1)).slice(0, maxNodes)
    dropped = system.services.length - services.length
  }
  const shown = new Set(services.map((s) => s.key))
  const named = idNamer('s')
  const nameOf = new Map(services.map((s) => [s.key, named(s.key.slice(s.key.indexOf(':', 4) + 1))]))
  const out = ['flowchart LR']
  const groups = ['ingress', 'services', 'queues', 'datastores', 'external']
  for (const g of groups) {
    const members = services.filter((s) => s.group === g)
    if (!members.length) continue
    out.push(`  subgraph ${g}[${quoted(GROUP_WORDS[g])}]`)
    for (const s of members) {
      const word = CHANGE_WORD[s.change]
      const label = quoted(word ? `${s.name} (${word})` : s.name)
      out.push(`    ${nameOf.get(s.key)}${(SHAPE[s.kind] || SHAPE.service)(label)}:::${s.change}`)
    }
    out.push('  end')
  }
  for (const e of system.edges) {
    if (!shown.has(e.from) || !shown.has(e.to)) continue
    const words = [e.protocol, e.change === 'removed' ? 'removed' : e.change === 'added' ? 'new' : e.change === 'changed' ? `was ${e.was?.protocol ?? 'none'}` : null].filter(Boolean).join(', ')
    const link = e.change === 'added' ? '==>' : e.change === 'removed' ? '-.->' : '-->'
    out.push(`  ${nameOf.get(e.from)} ${link}${words ? `|${quoted(words)}|` : ''} ${nameOf.get(e.to)}`)
  }
  for (const [change, style] of Object.entries(SYSTEM_CLASS)) if (services.some((s) => s.change === change)) out.push(`  classDef ${change} ${style}`)
  return { text: out.join('\n'), dropped }
}

/**
 * The whole architecture diff of a change: modules (impactOf) and the running system
 * (systemImpact). changedPaths: every path the change touches (and each rename's old path).
 */
export function architectureDiff(baseModel, headModel, delta, changedPaths) {
  const modules = impactOf(baseModel, headModel, delta, changedPaths)
  const system = systemImpact(baseModel, headModel)
  return { modules, system, empty: modules.empty && system.empty }
}
