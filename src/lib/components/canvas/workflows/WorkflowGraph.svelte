<script lang="ts">
  import {
    Background,
    BackgroundVariant,
    Controls,
    SvelteFlow,
    type Connection,
    type EdgeTypes,
    type NodeTypes
  } from '@xyflow/svelte'
  import '@xyflow/svelte/dist/style.css'
  import { GitBranch, ListPlus, Plus, Split } from 'lucide-svelte'
  import DeletableSmoothStepEdge from '#lib/components/canvas/workflows/DeletableSmoothStepEdge.svelte'
  import GraphInteractivityStatus from '#lib/components/canvas/workflows/GraphInteractivityStatus.svelte'
  import WorkflowNode from '#lib/components/canvas/workflows/WorkflowNode.svelte'
  import {
    createWorkflowStep,
    isWorkflowGraphDefinition,
    workflowDefinitionFromFlow,
    workflowDefinitionToFlow
  } from '#lib/workflows/definition.js'
  import type {
    WorkflowFlowEdge,
    WorkflowFlowNode
  } from '#lib/workflows/types.js'
  import type {
    Workflow,
    WorkflowDefinition,
    WorkflowStepType
  } from '#lib/workflows/schema.js'
  import { theme } from '#lib/stores/shared/theme.svelte.js'

  let {
    workflow,
    canEdit,
    lockedLabel,
    onDefinitionChange
  }: {
    workflow: Workflow
    canEdit: boolean
    lockedLabel?: string
    onDefinitionChange: (definition: WorkflowDefinition) => void | Promise<void>
  } = $props()

  let nodes = $state<WorkflowFlowNode[]>([])
  let edges = $state<WorkflowFlowEdge[]>([])
  let syncedKey = $state('')

  const nodeTypes: NodeTypes = {
    workflow: WorkflowNode
  }

  const edgeTypes: EdgeTypes = {
    smoothstep: DeletableSmoothStepEdge
  }

  $effect(() => {
    const nextKey = `${workflow.id}:${workflow.updatedAt}:${canEdit}:${JSON.stringify(
      workflow.definition
    )}`
    if (nextKey === syncedKey) {
      return
    }

    const flow = workflowDefinitionToFlow(workflow.definition)
    nodes = flow.nodes.map((node) => ({ ...node, deletable: canEdit }))
    edges = flow.edges.map((edge) => ({ ...edge, deletable: canEdit }))
    syncedKey = nextKey
  })

  function emitDefinition(next: WorkflowDefinition) {
    void onDefinitionChange(next)
  }

  function commitFlow() {
    if (!canEdit) return
    emitDefinition(
      workflowDefinitionFromFlow(nodes, edges, workflow.definition)
    )
  }

  function isEditableTarget(target: EventTarget | null) {
    if (!(target instanceof HTMLElement)) return false
    return (
      target.isContentEditable ||
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLSelectElement
    )
  }

  function deleteSelectedElements() {
    const selectedNodeIds = new Set(
      nodes.filter((node) => node.selected).map((node) => node.id)
    )
    const selectedEdgeIds = new Set(
      edges.filter((edge) => edge.selected).map((edge) => edge.id)
    )

    if (selectedNodeIds.size === 0 && selectedEdgeIds.size === 0) {
      return false
    }

    nodes = nodes.filter((node) => !selectedNodeIds.has(node.id))
    edges = edges.filter(
      (edge) =>
        !selectedEdgeIds.has(edge.id) &&
        !selectedNodeIds.has(edge.source) &&
        !selectedNodeIds.has(edge.target)
    )
    commitFlow()
    return true
  }

  function handleGraphKeydown(event: KeyboardEvent) {
    const isDeleteKey = event.key === 'Backspace' || event.key === 'Delete'
    const hasModifier =
      event.altKey || event.ctrlKey || event.metaKey || event.shiftKey

    if (
      canEdit &&
      isDeleteKey &&
      !hasModifier &&
      !isEditableTarget(event.target) &&
      deleteSelectedElements()
    ) {
      event.preventDefault()
    }

    event.stopPropagation()
  }

  function handleConnect(connection: Connection) {
    if (!canEdit || !connection.source || !connection.target) return
    const id = `${connection.source}->${connection.target}`
    if (edges.some((edge) => edge.id === id)) return
    edges = [
      ...edges,
      {
        id,
        source: connection.source,
        target: connection.target,
        sourceHandle: connection.sourceHandle,
        targetHandle: connection.targetHandle,
        type: 'smoothstep',
        markerEnd: { type: 'arrowclosed' },
        data: {}
      }
    ]
    commitFlow()
  }

  function addStep(type: WorkflowStepType) {
    const definition = workflow.definition
    if (!canEdit || !isWorkflowGraphDefinition(definition)) return
    emitDefinition({
      ...definition,
      steps: [...definition.steps, createWorkflowStep(definition, type)]
    })
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
  class="workflow-graph relative h-full min-h-[260px] overflow-hidden bg-background/80"
  role="application"
  aria-label="Workflow graph editor"
  tabindex="-1"
  onpointerdown={(event) => event.stopPropagation()}
  onpointermove={(event) => event.stopPropagation()}
  onpointerup={(event) => event.stopPropagation()}
  onkeydown={handleGraphKeydown}
>
  {#if canEdit}
    <div
      class="absolute top-3 left-3 z-10 flex items-center gap-1 rounded-md border border-border/80 bg-background/90 p-1 shadow-sm backdrop-blur"
    >
      <button
        type="button"
        class="flex h-8 items-center gap-1.5 rounded px-2 text-xs font-medium text-foreground transition hover:bg-muted"
        onclick={() => addStep('task')}
      >
        <Plus class="size-3.5" />
        Step
      </button>
      <button
        type="button"
        class="flex h-8 items-center gap-1.5 rounded px-2 text-xs font-medium text-foreground transition hover:bg-muted"
        onclick={() => addStep('decision')}
      >
        <Split class="size-3.5" />
        Decision
      </button>
      <button
        type="button"
        class="flex h-8 items-center gap-1.5 rounded px-2 text-xs font-medium text-foreground transition hover:bg-muted"
        onclick={() => addStep('output')}
      >
        <ListPlus class="size-3.5" />
        Output
      </button>
    </div>
  {/if}

  <SvelteFlow
    bind:nodes
    bind:edges
    fitView
    {nodeTypes}
    {edgeTypes}
    colorMode={theme.current}
    nodesDraggable={canEdit}
    nodesConnectable={canEdit}
    elementsSelectable={canEdit}
    deleteKey={canEdit ? ['Backspace', 'Delete'] : null}
    minZoom={0.25}
    maxZoom={1.5}
    defaultEdgeOptions={{
      type: 'smoothstep',
      markerEnd: { type: 'arrowclosed' as const }
    }}
    onconnect={handleConnect}
    onnodedragstop={commitFlow}
    ondelete={commitFlow}
    proOptions={{ hideAttribution: true }}
  >
    <Controls showLock={false} />
    <GraphInteractivityStatus {canEdit} {lockedLabel} />
    <Background variant={BackgroundVariant.Dots} gap={18} size={1} />
  </SvelteFlow>

  {#if nodes.length === 0}
    <div
      class="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-muted-foreground"
    >
      <div class="flex items-center gap-2">
        <GitBranch class="size-4" />
        Empty workflow
      </div>
    </div>
  {/if}
</div>
