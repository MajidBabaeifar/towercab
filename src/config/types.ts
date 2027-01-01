// The normalised workflow model the engine runs on (WF-1..WF-13).

import type { PlainTime } from '../util/schedule.ts';

export type Command = string[] | string;

/** WF-36: a plugin that brings in facts from outside (incidents, findings), checked every `every`. */
export interface FactsDef {
  id: string;
  title?: string;
  module: string;
  options?: Record<string, unknown>;
  every: string;
}

/** WF-36: the playbook metrics only a step's own number can fill (MET-76), by the name a flow uses. */
export const PLAYBOOK_NUMBERS = ['plan_match', 'policy_findings', 'eval_pass_rate', 'findings_per_scan'] as const;

export interface SourceDef {
  id: string;
  /** UI-3: how New item names a manual source, says what it does, and what it asks for besides the request */
  title?: string;
  description?: string;
  choose: ('repo' | 'autonomy')[];
  kind: 'manual' | 'mock' | 'plugin' | 'schedule';
  path?: string;
  module?: string;
  options?: Record<string, unknown>;
  autonomy_from?: { label?: string; field?: string };
  require_autonomy?: boolean;
  accept?: string;
  accept_reason?: string;
  defaults: { repo?: string; base_branch?: string; priority?: number; labels?: string[] };
  branch: string;
  actor_overrides: Record<string, 'mock'>;
  workflow?: string;
  /** ENG-21: load on this schedule in the background */
  poll?: string;
  /** WF-18: a schedule source's due times and the item it creates */
  schedule?: ScheduleDef;
}

/** WF-18: `every` (with an optional `start`) or `days` + `at`, in the server's local time. */
export interface ScheduleDef {
  every?: string;
  start?: string;
  days?: string[];
  at?: string;
  /** WF-30: version 3's `every`, as written and read; any one of them is a due time */
  plain?: PlainTime[];
  /** WF-30: stopped without being deleted */
  paused?: boolean;
  item: { title: string; repo?: string; base_branch?: string; labels: string[]; autonomy?: string; fields: Record<string, unknown> };
}

export interface AgentActor {
  id: string;
  kind: 'agent';
  adapter: string;
  model?: string;
  /** review: Claude's auto mode with file edits denied, for reviewers that run checks (AGT-2) */
  permissions: 'read_only' | 'review' | 'edit' | 'auto';
  args: string[];
  per_level: Record<string, Partial<Pick<AgentActor, 'model' | 'permissions' | 'args'>>>;
  command?: Command;
  mock?: string;
  writes?: string[];
  env: Record<string, string>;
  /** SAF-5: may push and use gh */
  push: boolean;
  /** SAF-6: may use remote tools and the network */
  network: boolean;
  /** SAF-6: sees every environment variable (env_deny not applied) */
  secrets: boolean;
  /** names env_deny would remove but this actor keeps (e.g. GH_TOKEN) */
  keep_env: string[];
  /** SAF-7: its sessions run in the sandbox */
  sandbox: boolean;
  /** WF-47: its sessions load the person's own Claude Code setup; absent when they do not */
  personal_setup?: true;
  /** WF-22: commands this agent alone may run without asking, on top of the flow's */
  allowed_commands?: string[];
  /** WF-22: the agent's instructions (its agents/<name>.md below the settings) */
  instructions?: string;
  /** WF-46: where it works, when its file says so */
  where?: Where;
  /** WF-46: why it can only work on this computer; absent when the cloud can take it */
  only_here?: string;
}
export interface ScriptActor {
  id: string;
  kind: 'script';
  run: Command;
  timeout: string;
  idempotent: boolean;
  writes?: string[];
  env: Record<string, string>;
  push: boolean;
  network: boolean;
  secrets: boolean;
}
export interface HumanActor {
  id: string;
  kind: 'human';
  description?: string;
}
/** WF-46: in Claude's cloud, or on this computer */
export type Where = 'cloud' | 'computer';
export type ActorDef = AgentActor | ScriptActor | HumanActor;

export interface AdapterDef {
  command?: Command;
  extra_args: string[];
  env: Record<string, string>;
  prompt_patterns: string[];
}

export interface SessionDef {
  context: 'fresh' | 'continue' | { resume: string };
  talk?: 'required';
  complete?: 'person';
  available_until?: string;
}

export interface WaitDef {
  until: Command;
  every: string;
  outcomes: string[];
  person_outcomes: string[];
  timeout?: { after: string; outcome: string };
  on: 'person' | 'system';
}

export interface StepDef {
  id: string;
  kind: 'agent' | 'script' | 'human' | 'parallel' | 'wait' | 'command' | 'github';
  actor?: string;
  actors?: string[];
  prompt?: string;
  /** WF-22: the prompt itself, kept in the flow version (version 3) */
  prompt_text?: string;
  session?: SessionDef;
  args: string[];
  wait?: WaitDef;
  when?: string;
  retry: number;
  /** ENG-28: the pause before the first retry; it doubles before each next one */
  retry_pause?: string;
  timeout?: string;
  idle_timeout?: string;
  allow_failure: boolean;
  on_restart: 'rerun' | 'resume' | 'block';
  /** named outputs → schema path (relative to home) */
  output: Record<string, string>;
  /** outcome enum: the step may end the stage with one of these */
  outcomes?: string[];
  inputs: Record<string, string>;
  /** ENG-44: the step's report names the ticket it wrote, which this source will list */
  ticket_source?: string;
  /** WF-21: a version 3 script step */
  command?: CommandStepDef;
  /** WF-21, ENG-30: a GitHub step Towercab does itself */
  github?: GitHubStepDef;
  /** WF-42: patterns of the files the step makes for the person; absent when it names none */
  artifacts?: string[];
}

/** WF-21: a script that says pass or fail, once or every so often. */
export interface CommandStepDef {
  run: Command;
  repeat_every?: string;
  give_up_after: string;
  push: boolean;
  network: boolean;
  /** ENG-26: runs once in each of the item's repositories */
  each_repository?: boolean;
}

/** WF-21, ENG-30 */
export interface GitHubStepDef {
  action: 'open_pull_request' | 'wait_for_checks' | 'merge';
  method: 'squash' | 'merge' | 'rebase';
  give_up_after: string;
  /** open_pull_request: the step whose agent wrote the pull request's title and body */
  pr_from?: string;
}

export type GateCond =
  | { kind: 'check'; when?: string; check: Command; else: string; timeout?: string }
  | { kind: 'verdict'; when?: string; step: string; output: string; field: string; map: Record<string, string> }
  | { kind: 'any'; when?: string; of: GateCond[]; else: string }
  | {
      kind: 'approval';
      when?: string;
      id: string;
      prompt?: string;
      choices: string[];
      map: Record<string, string>;
      comment: 'optional' | 'required' | { required_if: string[] };
      by: 'person';
    };

export interface EdgeTarget {
  to: string;
  carry: Record<string, string>;
  reset_visits?: boolean | string[];
}
export type Edge = EdgeTarget | { branches: (EdgeTarget & { if?: string })[] };

export interface StageDef {
  id: string;
  title: string;
  phase: string;
  description?: string;
  progress: 'show' | 'hide';
  /** short closing work (open a PR, merge): may use the finishing slots (ENG-9) */
  finishing?: boolean;
  steps: StepDef[];
  gate: GateCond[];
  on: Record<string, Edge>;
  max_visits: number | 'unbounded';
  on_exhausted?: Edge;
  /** ENG-16: what the stage needs from an item: field → what it is */
  needs: Record<string, string>;
  /** WF-21: version 3: the step a "no" goes back to; without it a "no" asks the person */
  on_fail?: string;
}

export interface RouteDef {
  id: string;
  title: string;
  when?: string;
  type?: string;
  stages: string[];
  /** WF-46: where its agents work, unless the item or the agent says otherwise */
  where?: Where;
}

export interface AgentHostDef {
  actor: string;
  prompt: string;
  /** WF-26: the coordinator's instructions, kept in the flow version (version 3) */
  prompt_text?: string;
  inform: string[];
  debounce: string;
  relay_timeout: string;
  hibernate_after: string;
  final_grace: string;
  own_initiative: boolean;
  max_own_actions_per_hour: number;
  edits: 'never' | 'while_no_writer';
  /** AGT-9: `on_demand` starts the coordinator when the person asks for it (or an interview needs it); `always` starts one with every item */
  start: 'on_demand' | 'always';
}

export interface NamingDef {
  key?: { field: string };
  type?: { labels?: string; field?: string; map?: Record<string, string>; default?: string };
  hint?: { field: string; refine: 'coordinator' | 'none' };
}

export interface Defaults {
  session?: SessionDef;
  retry: number;
  timeout: string;
  idle_timeout: string;
  max_visits: number | 'unbounded';
  workspace: 'worktree' | 'none';
  repo?: string;
  base_branch: string;
  shell: string;
  lint: Record<string, 'off' | 'warn' | 'error'>;
  person_quiet: string;
  output_nudges: number;
  cancel_grace: string;
}

export interface Workflow {
  version: 1 | 2 | 3;
  name: string;
  description?: string;
  variables: Record<string, unknown>;
  sources: Record<string, SourceDef>;
  /** WF-36: plugins that bring in facts from outside; absent in versions stored before they existed */
  facts?: Record<string, FactsDef>;
  /** WF-36: a number a step reports (`name`, or `step.name`) → the playbook metric it stands for */
  stands_for?: Record<string, string>;
  /** WF-37: the figures can be read at `/metrics` of the local server; absent when they cannot */
  offer_metrics?: true;
  actors: Record<string, ActorDef>;
  adapters: Record<string, AdapterDef>;
  autonomy: {
    levels: string[];
    /** WF-16: what each level is trusted with */
    defs: Record<string, LevelDef>;
    /** version 3 may have no default level: '' */
    default: string;
    raise_after_start: 'allow' | 'refuse';
  };
  limits: {
    max_running_sessions: number;
    max_live_coordinators: number;
    finishing_slots: number;
    /** WF-45: agents waiting for the person that do not count; absent when the flow does not say (2) */
    waiting_agents?: number;
    /** ENG-48: how many finished items of each flow keep their artifacts; absent when the flow does not say */
    keep_artifacts_of?: number;
    /** WF-46: how many agents work in the cloud at once; absent when the flow does not say */
    cloud_agents?: number;
    /** AGT-18: how long a cloud agent may be silent; absent when the flow does not say */
    cloud_silence?: string;
  };
  security: {
    unsafe_agent_args: 'refuse' | 'allow';
    env_deny: string[];
    agent_disallowed_commands: string[];
    agent_allowed_commands: string[];
    pretrust_workspaces: boolean;
    /** SAF-6: what every actor may reach unless it says otherwise */
    agent_access: Access;
    /** WF-47: every agent loads the person's own Claude Code setup unless its actor says otherwise; absent when not */
    personal_setup?: true;
    /** SAF-7: the sandbox agents run in */
    sandbox: SandboxDef;
  };
  defaults: Defaults;
  workflows: RouteDef[];
  coordinator?: AgentHostDef;
  naming?: NamingDef;
  stages: Record<string, StageDef>;
  /** REPO-1: named repositories */
  repos: Record<string, RepoDef>;
  /** REPO-2: git hosts beyond the built-in github */
  hosts: Record<string, HostDef>;
  /** ENG-16: set when any stage has needs, or when the interview asks for the command mode */
  interview?: InterviewDef;
  /** ENG-18, ENG-20: how freely agents may run commands */
  commands: CommandsDef;
}

/** ENG-18: a way agents may run commands on an item, chosen once per item. */
export interface CommandModeDef {
  description: string;
  /** command prefixes that run without the person, or '*' for any command in the workspace */
  allow: string[] | '*';
}

export interface CommandsDef {
  modes: Record<string, CommandModeDef>;
  default?: string;
  /** the interview asks the person for the mode */
  ask: boolean;
}

export interface RepoDef {
  id: string;
  /** `<host>:<owner>/<name>` */
  remote?: string;
  path?: string;
  base_branch?: string;
  /** REPO-6: run in each new workspace of this repository, with network, before work starts (e.g. npm ci) */
  setup?: string[];
}

export interface HostDef {
  id: string;
  kind: 'github';
  url: string;
}

export interface InterviewDef {
  actor: string;
  prompt?: string;
  max_visits: number;
}

/** SAF-7: `agents` puts every agent in the sandbox unless its actor says otherwise. */
export interface SandboxDef {
  agents: boolean;
  /** more folders agents may write: `~/x`, absolute, or relative to the flow's home */
  write: string[];
  /** more paths agents find empty */
  hide: string[];
}

/** SAF-5, SAF-6: what an actor's sessions may reach. */
export interface Access {
  push: boolean;
  network: boolean;
  secrets: boolean;
}

export interface LevelDef {
  description?: string;
  /** approval ids or stage ids this level decides on its own; '*' = every approval */
  passes: string[] | '*';
  /** WF-20: version 3: the steps an item at this level waits for the person's approval before */
  ask_before?: string[];
}

export interface Diagnostic {
  code: string;
  message: string;
  file: string;
  line: number;
  col: number;
  severity: 'error' | 'warning';
}
