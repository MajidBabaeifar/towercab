// WF-46: where an agent works: in Claude's cloud, or on this computer.

import type { AgentActor, Where, Workflow } from './types.ts';

export const CLOUD_AGENTS = 4;
export const CLOUD_SILENCE = 'PT1H';

export function isWhere(v: unknown): v is Where {
  return v === 'cloud' || v === 'computer';
}

export function whereProblem(v: unknown): string {
  return `where is '${String(v)}'. Use cloud (Claude's cloud) or computer (this computer).`;
}

/** Why this agent cannot work in the cloud, or undefined when it can. */
export function onlyHere(a: AgentActor): string | undefined {
  return a.adapter === 'claude' ? a.only_here : `it runs on ${a.adapter}`;
}

/** The item's own word, then the agent's, then the flow's, then this computer. `here`: the agents the person moved here. */
export function whereOf(wf: Workflow, item: { route: string; fields: Record<string, unknown>; here?: string[] | null }, agent: string): Where {
  const a = wf.actors[agent];
  if (wf.version !== 3 || a?.kind !== 'agent' || item.here?.includes(agent)) return 'computer';
  if (isWhere(item.fields.where)) return item.fields.where;
  return a.where ?? wf.workflows.find((w) => w.id === item.route)?.where ?? 'computer';
}

/** The agents of the item's flow, in the order of its steps. */
export function agentsOf(wf: Workflow, route: string): string[] {
  const stages = wf.workflows.find((w) => w.id === route)?.stages ?? [];
  return [...new Set(stages.flatMap((s) => wf.stages[s]?.steps.map((x) => (x.kind === 'agent' ? x.actor : undefined)) ?? []).filter((x): x is string => !!x))];
}
