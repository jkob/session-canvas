// Usage: npx tsx scripts/plan-dry.mts "<your Linear display name>"
import { plan } from '../server/cruise.ts'
import { store } from '../server/db.ts'
const { sessions } = await (await fetch('http://127.0.0.1:4310/api/sessions')).json()
const lanes = store.lanes()
for (const project of store.projects()) {
  const scopes = ['project', ...lanes.filter((l) => l.projectId === project.id).map((l) => l.milestoneId)]
  for (const scope of scopes) {
    const actions = plan({ now: Date.now(), sessions, tickets: store.tickets(), edges: store.edges(), lanes, runs: store.runs(), me: process.argv[2] ?? null,
      cruises: [{ projectId: project.id, scope, status: 'on', reason: null, startedAt: 0 }] })
    const name = scope === 'project' ? 'WHOLE PROJECT' : lanes.find((l) => l.milestoneId === scope && l.projectId === project.id)?.name
    console.log(`${project.name.slice(0, 22)} | ${name}:`, actions.map((a) => `${a.type} ${'ticket' in a ? a.ticket.identifier : ''}`).join(', ') || '(nothing to do)')
  }
}
