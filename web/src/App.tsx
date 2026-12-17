import { UsageMeters } from './UsageMeters'
import { Background, Controls, MarkerType, ReactFlow, useNodesState, type Edge as FlowEdge, type Node, type ReactFlowInstance } from '@xyflow/react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { PROJECT_SCOPE, type DraftTicket, type Project, type WallEntry } from '../../shared'
import { DraftDialog } from './DraftDialog'
import { api, useLive } from './api'
import { FocusContext, nodeTypes } from './nodes'
import { ProjectDialog } from './ProjectDialog'
import { Search } from './Search'
import { isSessionKey, isShortcut, openTicketSession, stepSession } from './keys'
import { SettingsDialog } from './SettingsDialog'
import { Shortcuts } from './Shortcuts'
import { SessionList } from './SessionList'
import { Sidebar } from './Sidebar'
import { viewTickets } from './status'
import { wallWidth } from './Wall'
import { WallDialog } from './WallDialog'

type Selection = { ticketId: number | null; paneId: string | null; bossProjectId?: number } | null

export function App() {
  const [selection, setSelection] = useState<Selection>(null)
  const [dialog, setDialog] = useState<Project | null>(null)
  const [syncing, setSyncing] = useState(false)
  const [draft, setDraft] = useState<DraftTicket | null>(null)
  const [wallEdit, setWallEdit] = useState<{ project: Project; entry: WallEntry | { kind: WallEntry['kind'] } } | null>(null)
  const [sessionTabSignal, setSessionTabSignal] = useState(0)
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    try {
      return Number(localStorage.getItem('sidebarWidth')) || 520
    } catch {
      return 520
    }
  })
  const resizeSidebar = (width: number) => {
    const next = Math.round(Math.min(Math.max(width, 380), window.innerWidth - 420))
    setSidebarWidth(next)
    try {
      localStorage.setItem('sidebarWidth', String(next))
    } catch {}
  }
  const [nodes, setNodes, onNodesChange] = useNodesState<Node>([])
  const dragging = useRef(false)
  const flow = useRef<ReactFlowInstance | null>(null)
  const [hovered, setHovered] = useState<number | null>(null)
  const [wallColumns, setWallColumns] = useState<Record<number, number>>({})

  const [watched, setWatched] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [showShortcuts, setShowShortcuts] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  const [focusComposer, setFocusComposer] = useState(false)

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // Works while typing too, so you can jump between sessions from the input.
      const digit = /^Digit([1-9])$/.exec(event.code)
      if (digit && isSessionKey(event) && !document.querySelector('.scrim, .search-scrim')) {
        if (openTicketSession(Number(digit[1]) - 1)) {
          event.preventDefault()
          setFocusComposer(true)
        }
        return
      }
      if (!isShortcut(event)) return
      const key = event.key.toLowerCase()
      if (key === '?') setShowShortcuts(true)
      else if (key === 'j' || key === 'k') stepSession(key === 'j' ? 1 : -1)
      else return
      event.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  const alertError = (err: Error) => setNotice(err.message)
  const { board, sessions, herdrError, connected, transcript } = useLive(watched)

  const views = useMemo(
    () => viewTickets(board.tickets, board.edges, sessions.filter((s) => s.bossProjectId === null), board.runs, board.me, board.watches),
    [board, sessions],
  )
  // In a project set to show only the user's tickets, other people's tickets and the arrows to them are left off the canvas.
  const hidden = useMemo(() => new Set(views.filter((v) => v.theirs && board.projects.find((p) => p.id === v.ticket.projectId)?.onlyMine).map((v) => v.ticket.id)), [views, board.projects])
  const linked = useMemo(() => new Set(views.flatMap((v) => v.sessions.map((s) => s.paneId))), [views])
  const otherSessions = sessions.filter((s) => !linked.has(s.paneId) && s.bossProjectId === null)
  const bossProject = board.projects.find((p) => p.id === selection?.bossProjectId) ?? null
  const openBoss = (projectId: number) => {
    setSelection({ ticketId: null, paneId: null, bossProjectId: projectId })
    setSessionTabSignal((n) => n + 1)
  }

  const selectedView = views.find((v) => v.ticket.id === selection?.ticketId) ?? null
  const candidates = bossProject
    ? sessions.filter((s) => s.bossProjectId === bossProject.id)
    : selectedView
      ? selectedView.sessions
      : sessions.filter((s) => s.paneId === selection?.paneId)
  const selectedSession = candidates.find((s) => s.paneId === selection?.paneId) ?? candidates[0] ?? null

  useEffect(() => setWatched(selectedSession?.sessionId ?? null), [selectedSession?.sessionId])

  const focusId = hovered ?? selection?.ticketId ?? null
  const graph = useMemo(() => {
    const byKey = new Map(views.map((v) => [`${v.ticket.projectId}:${v.ticket.identifier}`, v]))
    const links = board.edges.flatMap((edge) => {
      const from = byKey.get(`${edge.projectId}:${edge.blocker}`)
      const to = byKey.get(`${edge.projectId}:${edge.blocked}`)
      return from && to ? [{ from, to }] : []
    })
    const next = new Map<number, number[]>()
    for (const { from, to } of links) next.set(from.ticket.id, [...(next.get(from.ticket.id) ?? []), to.ticket.id])
    const reaches = (start: number, goal: number, seen = new Set<number>()): boolean =>
      (next.get(start) ?? []).some((id) => id === goal || (!seen.has(id) && (seen.add(id), reaches(id, goal, seen))))
    const direct = links.filter(
      ({ from, to }) => !(next.get(from.ticket.id) ?? []).some((mid) => mid !== to.ticket.id && reaches(mid, to.ticket.id)),
    )
    return { direct }
  }, [board.edges, views])

  const related = useMemo(() => {
    if (focusId === null) return null
    const ids = new Set([focusId])
    const walk = (id: number, forward: boolean) => {
      for (const { from, to } of graph.direct) {
        const [here, there] = forward ? [from.ticket.id, to.ticket.id] : [to.ticket.id, from.ticket.id]
        if (here === id && !ids.has(there)) {
          ids.add(there)
          walk(there, forward)
        }
      }
    }
    walk(focusId, true)
    walk(focusId, false)
    return ids.size > 1 ? ids : null
  }, [focusId, graph])

  const locate = (ticketId: number) => {
    const ticket = board.tickets.find((t) => t.id === ticketId)
    const project = board.projects.find((p) => p.id === ticket?.projectId)
    if (!ticket || !project || !flow.current) return
    const x = project.x + ticket.x + 120
    const y = project.y + ticket.y + 48
    // The canvas narrows when the sidebar opens; centre once it has its new width.
    setTimeout(() => flow.current?.setCenter(x, y, { zoom: Math.max(flow.current.getZoom(), 0.9), duration: 400 }), 150)
  }

  /** Centres the canvas on a wall entry and makes it blink, so it stands out among the others. */
  const locateEntry = (entry: WallEntry) => {
    const box = document.querySelector<HTMLElement>(`[data-wall-entry="${entry.id}"]`)
    if (!box || !flow.current) return
    const rect = box.getBoundingClientRect()
    const at = flow.current.screenToFlowPosition({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 })
    flow.current.setCenter(at.x, at.y, { zoom: Math.max(flow.current.getZoom(), 0.9), duration: 400 })
    const accent = getComputedStyle(box).getPropertyValue('--accent').trim()
    box.animate([{ boxShadow: `0 0 0 2px ${accent}` }, { boxShadow: `0 0 0 2px ${accent}`, offset: 0.7 }, { boxShadow: '0 0 0 2px transparent' }], { duration: 2400, easing: 'ease-out' })
  }

  const edges: FlowEdge[] = useMemo(
    () =>
      graph.direct.filter(({ from, to }) => !hidden.has(from.ticket.id) && !hidden.has(to.ticket.id)).map(({ from, to }) => {
        const open = from.tone !== 'done'
        const hot = related?.has(from.ticket.id) && related.has(to.ticket.id)
        const color = `var(--${hot ? 'accent' : open ? 'amber' : 'grey'})`
        return {
          id: `${from.ticket.id}>${to.ticket.id}`,
          source: `t-${from.ticket.id}`,
          target: `t-${to.ticket.id}`,
          className: `${open ? 'edge-open' : 'edge-cleared'}${related ? (hot ? ' edge-hot' : ' edge-dim') : ''}`,
          markerEnd: { type: MarkerType.ArrowClosed, color, width: 16, height: 16 },
          zIndex: hot ? 2 : 1,
        }
      }),
    [graph, related, hidden],
  )
  const draftEdges: FlowEdge[] = useMemo(
    () =>
      board.plans.flatMap((plan) =>
        plan.tickets.flatMap((ticket) =>
          ticket.blockedBy.map((blocker) => ({
            id: `d-${plan.projectId}-${blocker}>${ticket.key}`,
            source: `d-${plan.projectId}-${blocker}`,
            target: `d-${plan.projectId}-${ticket.key}`,
            className: 'edge-open edge-draft',
            markerEnd: { type: MarkerType.ArrowClosed, color: 'var(--amber)', width: 16, height: 16 },
          })),
        ),
      ),
    [board.plans],
  )

  useEffect(() => {
    if (dragging.current) return
    const areaHeight = (project: Project) => {
      const plan = board.plans.find((p) => p.projectId === project.id)
      return plan ? (views.some((v) => v.ticket.projectId === project.id) ? project.h : 0) + plan.h : project.h
    }
    const projectNodes: Node[] = board.projects.map((project) => {
      const mine = views.filter((v) => v.ticket.projectId === project.id)
      const plan = board.plans.find((p) => p.projectId === project.id) ?? null
      return {
        id: `p-${project.id}`,
        type: 'project',
        position: { x: project.x, y: project.y },
        style: { width: plan ? Math.max(project.w, plan.w) : project.w, height: areaHeight(project) },
        dragHandle: '.area-head',
        data: {
          project,
          views: mine,
          needsYou: mine.filter((v) => v.tone === 'needs-you').length,
          working: mine.filter((v) => v.tone === 'working').length,
          questions: board.wall.filter((e) => e.projectId === project.id && (e.status === 'open' || e.status === 'proposed')).length,
          onSync: () => api('POST', `/projects/${project.id}/sync`).catch(alertError),
          onTidy: () => api('POST', `/projects/${project.id}/layout`).catch(alertError),
          onEdit: () => setDialog(project),
          onBoss: () => openBoss(project.id),
          plan,
          canScope: !plan && !mine.length && Boolean(project.linearProjectId) && !sessions.some((s) => s.bossProjectId === project.id),
          onScope: () => api('POST', `/projects/${project.id}/scope`).then(() => openBoss(project.id), alertError),
          onApprove: () => api('POST', `/projects/${project.id}/approve`).catch(alertError),
          onDiscard: () => window.confirm('Discard the draft plan? Nothing has been created in Linear.') && api('DELETE', `/projects/${project.id}/plan`).catch(alertError),
          cruise: board.cruises.find((c) => c.projectId === project.id && c.scope === PROJECT_SCOPE) ?? null,
          onCruise: (on: boolean) => api('POST', `/projects/${project.id}/cruise`, { scope: PROJECT_SCOPE, on }).catch(alertError),
          bossStatus: sessions.find((s) => s.bossProjectId === project.id)?.status ?? null,
          onResized: (w: number, h: number) => api('PATCH', `/projects/${project.id}`, { w, h }),
          theirs: mine.filter((v) => v.theirs).length,
          onOnlyMine: () => api('PATCH', `/projects/${project.id}`, { onlyMine: !project.onlyMine }).catch(alertError),
          reviews: board.reviewRequests.flatMap((request) => {
            const ticket = mine.find((v) => v.ticket.prs.some((pr) => pr.url === request.url))?.ticket
            return ticket ? [{ ...request, identifier: ticket.identifier }] : []
          }),
        },
      }
    })
    const wallNodes: Node[] = board.projects.map((project) => ({
      id: `w-${project.id}`,
      type: 'wall',
      parentId: `p-${project.id}`,
      position: { x: -(wallWidth(wallColumns[project.id] ?? 1) + 32), y: 0 },
      draggable: false,
      selectable: false,
      data: {
        project,
        entries: board.wall.filter((entry) => entry.projectId === project.id),
        me: board.me,
        docUrl: board.wallDocs[project.id] ?? null,
        height: Math.max(areaHeight(project), 240),
        onColumns: (columns: number) => setWallColumns((all) => (all[project.id] === columns ? all : { ...all, [project.id]: columns })),
        onEdit: (entry: WallEntry | { kind: WallEntry['kind'] }) => setWallEdit({ project, entry }),
        onError: alertError,
      },
    }))
    const laneNodes: Node[] = board.lanes.flatMap((lane) => {
      const project = board.projects.find((p) => p.id === lane.projectId)
      if (!project) return []
      const count = board.tickets.filter(
        (t) => t.projectId === lane.projectId && (t.milestoneId ?? '') === lane.milestoneId,
      ).length
      return [
        {
          id: `l-${lane.projectId}-${lane.milestoneId || 'none'}`,
          type: 'lane',
          parentId: `p-${lane.projectId}`,
          position: { x: 12, y: lane.y },
          style: { width: project.w - 24, height: lane.h },
          draggable: false,
          selectable: false,
          focusable: false,
          className: 'lane-node',
          data: {
            lane,
            count,
            cruise: board.cruises.find((c) => c.projectId === lane.projectId && c.scope === lane.milestoneId) ?? null,
            onCruise: (on: boolean) => api('POST', `/projects/${lane.projectId}/cruise`, { scope: lane.milestoneId, on }).catch(alertError),
          },
        },
      ]
    })
    const ticketNodes: Node[] = views.filter((view) => !hidden.has(view.ticket.id)).map((view) => ({
      id: `t-${view.ticket.id}`,
      type: 'ticket',
      parentId: `p-${view.ticket.projectId}`,
      extent: 'parent',
      position: { x: view.ticket.x, y: view.ticket.y },
      data: {
        view,
        selected: selection?.ticketId === view.ticket.id,
        onOpen: () => setSelection({ ticketId: view.ticket.id, paneId: null }),
      },
    }))
    const draftNodes: Node[] = board.plans.flatMap((plan) => {
      const project = board.projects.find((p) => p.id === plan.projectId)
      if (!project) return []
      const top = board.tickets.some((t) => t.projectId === plan.projectId) ? project.h : 0
      const fixed = { parentId: `p-${plan.projectId}`, draggable: false, selectable: false }
      return [
        ...plan.lanes.map((lane, index) => ({
          ...fixed,
          id: `dl-${plan.projectId}-${index}`,
          type: 'draftLane',
          position: { x: 12, y: top + lane.y },
          style: { width: Math.max(project.w, plan.w) - 24, height: lane.h },
          focusable: false,
          className: 'lane-node',
          data: { name: lane.name, count: lane.count },
        })),
        ...plan.tickets.map((ticket) => ({
          ...fixed,
          id: `d-${plan.projectId}-${ticket.key}`,
          type: 'draft',
          position: { x: ticket.x, y: top + ticket.y },
          data: { ticket, onOpen: () => setDraft(ticket) },
        })),
      ]
    })
    setNodes((current) => {
      const old = new Map(current.map((n) => [n.id, n])) // A node rebuilt without its measured size is hidden until React Flow measures it again, which can be never.
      return [...projectNodes, ...wallNodes, ...laneNodes, ...draftNodes, ...ticketNodes].map((node) => ({ ...node, selected: Boolean(old.get(node.id)?.selected), measured: old.get(node.id)?.measured }))
    })
  }, [board, views, sessions, selection?.ticketId, wallColumns, hidden])

  const needsYou = sessions.filter((s) => s.status !== 'working').length
  const working = sessions.length - needsYou

  return (
    <div className="app">
      <header className="topbar">
        <div className="topbar-side">
        <h1>Session Canvas</h1>
        <span className="count needs-you">{needsYou} waiting for you</span>
        <span className="count working">{working} working</span>
        {!connected && <span className="count offline">Server offline, reconnecting…</span>}
        {herdrError && <span className="count offline">{herdrError}</span>}
        {notice && (
          <span className="count offline" onClick={() => setNotice(null)}>
            {notice} ✕
          </span>
        )}
        </div>
        <Search
          views={views}
          projects={board.projects}
          wall={board.wall}
          reviewRequests={board.reviewRequests}
          onPick={(ticketId) => {
            setSelection({ ticketId, paneId: null })
            locate(ticketId)
          }}
          onPickWall={locateEntry}
        />
        <div className="topbar-side is-end">
        <UsageMeters usage={board.usage} />
        <button className="ghost shortcuts-button" onClick={() => setShowSettings(true)} title="Settings" aria-label="Settings">
          ⚙
        </button>
        <button className="ghost shortcuts-button" onClick={() => setShowShortcuts(true)} title="Keyboard shortcuts (?)" aria-label="Keyboard shortcuts">
          ?
        </button>
        {board.linearConfigured && (
          <button
            disabled={syncing}
            onClick={() => {
              setSyncing(true)
              api('POST', '/sync').catch(alertError).finally(() => setSyncing(false))
            }}
          >
            {syncing ? 'Syncing…' : 'Sync with Linear'}
          </button>
        )}
        </div>
      </header>

      <div className="main">
        <SessionList
          views={views}
          projects={board.projects}
          bossSessions={sessions.filter((s) => s.bossProjectId !== null)}
          selectedBossId={bossProject?.id ?? null}
          onOpenBoss={openBoss}
          otherSessions={otherSessions}
          selectedPaneId={selectedSession?.paneId ?? null}
          onOpen={(ticketId, paneId) => {
            setSelection({ ticketId, paneId })
            setSessionTabSignal((n) => n + 1)
          }}
          onLocate={locate}
          onError={alertError}
        />

        <div className="canvas">
          <FocusContext.Provider value={related}>
          <ReactFlow
            nodes={nodes}
            edges={draftEdges.length ? [...edges, ...draftEdges] : edges}
            nodeTypes={nodeTypes}
            onNodesChange={onNodesChange}
            onNodeDragStart={() => (dragging.current = true)}
            onNodeDragStop={(_, node) => {
              dragging.current = false
              const [kind, id] = node.id.split('-')
              if (kind === 'l' || kind === 'w') return
              api('PATCH', `/${kind === 'p' ? 'projects' : 'tickets'}/${id}`, node.position).catch(alertError)
            }}
            onPaneClick={() => setSelection(null)}
            onNodeClick={(event, node) => {
              if (node.type !== 'ticket' && node.type !== 'wall' && node.type !== 'draft' && !(event.target as HTMLElement).closest('button')) setSelection(null)
            }}
            onNodeMouseEnter={(_, node) => node.type === 'ticket' && setHovered(Number(node.id.slice(2)))}
            onNodeMouseLeave={() => setHovered(null)}
            nodesConnectable={false}
            deleteKeyCode={null}
            minZoom={0.2}
            panOnScroll
            fitView
            onInit={(instance) => (flow.current = instance)}
            fitViewOptions={{ maxZoom: 1, padding: 0.15 }}
            proOptions={{ hideAttribution: true }}
          >
            <Background gap={24} />
            <Controls showInteractive={false} />
          </ReactFlow>
          </FocusContext.Provider>
          {board.edges.length > 0 && (
            <div className="legend">
              <span><i className="line open" /> blocks, not done yet</span>
              <span><i className="line cleared" /> blocker is done</span>
              <span className="hint">Arrows point from a blocker to the ticket it blocks. Hover a ticket to trace its chain.</span>
            </div>
          )}
          {!board.projects.length && (
            <div className="canvas-empty">
              <h2>No projects yet</h2>
              <p>
                {board.linearConfigured
                  ? 'Started or planned Linear projects that you lead or are a member of appear here.'
                  : 'Add LINEAR_API_KEY to the .env file and restart the server to sync your Linear projects.'}
              </p>
            </div>
          )}
        </div>

        {selection && (selectedView || selectedSession || bossProject) && (
          <Sidebar
            view={selectedView}
            boss={
              bossProject && {
                project: bossProject,
                hasHistory: board.bossHistory.includes(bossProject.id),
                views: views.filter((v) => v.ticket.projectId === bossProject.id),
                wall: board.wall.filter((e) => e.projectId === bossProject.id),
                lanes: board.lanes.filter((l) => l.projectId === bossProject.id),
              }
            }
            onOpenTicket={(ticketId) => {
              setSelection({ ticketId, paneId: null })
              locate(ticketId)
            }}
            sessions={candidates}
            session={selectedSession}
            transcript={transcript}
            onPickSession={(paneId) => setSelection({ ...selection, paneId })}
            onClose={() => setSelection(null)}
            onLocate={locate}
            width={sidebarWidth}
            sessionTabSignal={sessionTabSignal}
            focusComposer={focusComposer}
            onComposerFocused={() => setFocusComposer(false)}
            onResize={resizeSidebar}
          />
        )}
      </div>

      {wallEdit && <WallDialog project={wallEdit.project} entry={wallEdit.entry} onClose={() => setWallEdit(null)} />}
      {dialog && <ProjectDialog project={dialog} defaultRepo={board.defaultRepo} onClose={() => setDialog(null)} />}
      {draft && <DraftDialog ticket={draft} onClose={() => setDraft(null)} />}
      {showShortcuts && <Shortcuts onClose={() => setShowShortcuts(false)} />}
      {showSettings && <SettingsDialog settings={board.settings} onClose={() => setShowSettings(false)} />}
    </div>
  )
}
