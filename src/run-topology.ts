import type { WorkOrchestrationGate, WorkOrchestrationTask, WorkRunStep } from './superagent';

export interface RunTopologyNode {
  id: string;
  title: string;
  status: string;
  depth: number;
  dependsOn: string[];
  ticketId?: string;
  gateTitle?: string;
  gateStatus?: string;
}

export interface RunTopology {
  mode: 'tasks' | 'steps' | 'empty';
  nodes: RunTopologyNode[];
  layers: RunTopologyNode[][];
  edges: { from: string; to: string }[];
  openGates: number;
  /** 同名子任务：可能是两个 Agent 在执行同一件事。 */
  duplicates: { title: string; ids: string[] }[];
}

/** 把编排任务（或计划步骤）折成按依赖分层的视图；环不会让渲染卡死。 */
export function buildRunTopology(input: {
  tasks?: WorkOrchestrationTask[];
  gates?: WorkOrchestrationGate[];
  steps?: WorkRunStep[];
}): RunTopology {
  const tasks = input.tasks || [];
  const gates = input.gates || [];
  const steps = input.steps || [];
  if (tasks.length) return fromTasks(tasks, gates);
  if (steps.length) return fromSteps(steps);
  return { mode: 'empty', nodes: [], layers: [], edges: [], openGates: 0, duplicates: [] };
}

function fromTasks(tasks: WorkOrchestrationTask[], gates: WorkOrchestrationGate[]): RunTopology {
  const ids = new Set(tasks.map(task => task.id));
  const gatesById = new Map(gates.map(gate => [gate.id, gate]));
  const nodes = new Map<string, RunTopologyNode>();
  for (const task of tasks) {
    const gate = task.gateId ? gatesById.get(task.gateId) : undefined;
    nodes.set(task.id, {
      id: task.id,
      title: task.title || '未命名任务',
      status: task.status,
      depth: 0,
      dependsOn: (task.dependsOn || []).filter(id => ids.has(id) && id !== task.id),
      ...(task.ticketId ? { ticketId: task.ticketId } : {}),
      ...(gate ? { gateTitle: gate.title, gateStatus: gate.status } : {})
    });
  }

  const memo = new Map<string, number>();
  const depthOf = (id: string, seen: Set<string>): number => {
    const cached = memo.get(id);
    if (cached !== undefined) return cached;
    const node = nodes.get(id);
    if (!node || seen.has(id)) return 0;
    seen.add(id);
    let depth = 0;
    for (const dependency of node.dependsOn) depth = Math.max(depth, depthOf(dependency, seen) + 1);
    memo.set(id, depth);
    return depth;
  };
  for (const node of nodes.values()) node.depth = depthOf(node.id, new Set());

  const edges = [...nodes.values()].flatMap(node => node.dependsOn.map(from => ({ from, to: node.id })));
  return {
    mode: 'tasks',
    nodes: [...nodes.values()],
    layers: groupByDepth(nodes.values()),
    edges,
    openGates: gates.filter(gate => gate.status === 'open').length,
    duplicates: duplicatesOf(nodes.values())
  };
}

function fromSteps(steps: WorkRunStep[]): RunTopology {
  const nodes = steps.map((step, index) => ({
    id: `step-${index}`,
    title: step.role || `步骤 ${index + 1}`,
    status: step.status,
    depth: index,
    dependsOn: index > 0 ? [`step-${index - 1}`] : [],
    ...(step.ticketId ? { ticketId: step.ticketId } : {})
  }));
  return {
    mode: 'steps',
    nodes,
    layers: groupByDepth(nodes),
    edges: nodes.slice(1).map((node, index) => ({ from: `step-${index}`, to: node.id })),
    openGates: 0,
    duplicates: []
  };
}

function duplicatesOf(nodes: Iterable<RunTopologyNode>): { title: string; ids: string[] }[] {
  const groups = new Map<string, { title: string; ids: string[] }>();
  for (const node of nodes) {
    const title = node.title.trim();
    if (!title) continue;
    const key = title.replace(/\s+/g, ' ').toLowerCase();
    const group = groups.get(key);
    if (group) group.ids.push(node.id);
    else groups.set(key, { title, ids: [node.id] });
  }
  return [...groups.values()].filter(group => group.ids.length > 1);
}

function groupByDepth(nodes: Iterable<RunTopologyNode>): RunTopologyNode[][] {
  const layers: RunTopologyNode[][] = [];
  for (const node of nodes) {
    while (layers.length <= node.depth) layers.push([]);
    layers[node.depth].push(node);
  }
  return layers;
}
