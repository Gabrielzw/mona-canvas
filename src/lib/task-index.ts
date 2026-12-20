import type { Task, Output } from "./ai";

export interface Index {
  tasks: Task[];
  outputs: Output[];
  tasksByNodeId: Map<string, Task[]>;
  outputsByNodeId: Map<string, Output[]>;
  activeOutputByNodeId: Map<string, Output>;
}

export function groupByNode<T extends { nodeId: string }>(rows: T[]) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const items = groups.get(row.nodeId);
    if (items) items.push(row);
    else groups.set(row.nodeId, [row]);
  }
  return groups;
}

export function indexOutputs(outputs: Output[]) {
  return {
    outputs,
    outputsByNodeId: groupByNode(outputs),
    activeOutputByNodeId: new Map(outputs.filter((o) => o.active).map((o) => [o.nodeId, o])),
  };
}

export function replaceHistory(state: Index, nodeId: string, history: Output[]) {
  const outputsByNodeId = new Map(state.outputsByNodeId);
  const activeOutputByNodeId = new Map(state.activeOutputByNodeId);
  outputsByNodeId.set(nodeId, history);
  const active = history.find((o) => o.active);
  if (active) activeOutputByNodeId.set(nodeId, active);
  else activeOutputByNodeId.delete(nodeId);
  return {
    outputsByNodeId,
    activeOutputByNodeId,
    outputs: [...history, ...state.outputs.filter((o) => o.nodeId !== nodeId)],
  };
}

// One store notification per burst. Retain the exact arrays of unaffected nodes.
export function mergeEvents(state: Index, events: Task[]): Index {
  const incoming = new Map<string, Task>();
  for (const task of events) {
    if (!incoming.get(task.id)?.finishedAt || task.finishedAt) incoming.set(task.id, task);
  }
  const tasksByNodeId = new Map(state.tasksByNodeId);
  const dirty = new Map<string, Task[]>();
  const results: Output[] = [];
  for (const event of incoming.values()) {
    const { output, ...task } = event;
    const group = dirty.get(task.nodeId) ?? [...(tasksByNodeId.get(task.nodeId) ?? [])];
    const index = group.findIndex((t) => t.id === task.id);
    const old = group[index];
    if (old?.finishedAt && !task.finishedAt) continue;
    if (index < 0) group.push(task);
    else group[index] = task;
    dirty.set(task.nodeId, group);
    if (output && !state.outputsByNodeId.get(task.nodeId)?.some((o) => o.id === output.id)) results.push(output);
  }
  if (!dirty.size) return state;
  const newest = (a: Task, b: Task) => (b.seq ?? 0) - (a.seq ?? 0);
  const tasks = state.tasks.filter((t) => !dirty.has(t.nodeId));
  for (const [id, group] of dirty) {
    group.sort(newest);
    const batch = group[0].batch?.id;
    const current = group.filter((t, i) => !i || !t.finishedAt || (batch && t.batch?.id === batch));
    tasksByNodeId.set(id, current);
    tasks.push(...current);
  }
  tasks.sort(newest);
  if (!results.length) return { ...state, tasks, tasksByNodeId };
  const outputsByNodeId = new Map(state.outputsByNodeId);
  const activeOutputByNodeId = new Map(state.activeOutputByNodeId);
  const changed = groupByNode(results);
  const additions: Output[] = [];
  for (const [id, rows] of changed) {
    const history = [...rows, ...(outputsByNodeId.get(id) ?? [])].sort(
      (a, b) => (b.ordinal ?? 0) - (a.ordinal ?? 0),
    );
    const active = history.find((o) => o.active);
    if (active) activeOutputByNodeId.set(id, active);
    const items = history.map((o) => (o.active && o !== active ? { ...o, active: false } : o));
    outputsByNodeId.set(id, items);
    additions.push(...items);
  }
  return {
    tasks,
    tasksByNodeId,
    outputsByNodeId,
    activeOutputByNodeId,
    outputs: [...additions, ...state.outputs.filter((o) => !changed.has(o.nodeId))],
  };
}
