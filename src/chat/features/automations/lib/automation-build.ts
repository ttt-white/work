import type { AutomationConfig } from '../../../../mygo.ts';
import type { ActionGrant } from './automation-actions.ts';
import { initialAutomation } from './automations.ts';

export type PipelinePlan = {
  mode: 'build' | 'inspect';
  draft: { target: { kind: 'product' | 'project'; key: string }; values: Record<string, string | boolean> };
  job: string;
  title: string;
  branch: string;
  tag: string;
  source: string;
  impact: string;
  deploy: boolean;
  components: string[];
  images: string[];
  params: Record<string, string | boolean>;
};
export function readPlan(raw?: string): PipelinePlan | undefined {
  if (!raw) return;
  try {
    const p = JSON.parse(raw) as PipelinePlan;
    const strings = (v: unknown) => Array.isArray(v) && v.every((item) => typeof item === 'string');
    const fields = (v: unknown) =>
      !!v &&
      typeof v === 'object' &&
      !Array.isArray(v) &&
      Object.values(v).every((item) => typeof item === 'string' || typeof item === 'boolean');
    if (
      (p.mode === 'build' || p.mode === 'inspect') &&
      typeof p.deploy === 'boolean' &&
      [p.job, p.title, p.branch, p.tag, p.source, p.impact, p.draft?.target?.key].every((v) => typeof v === 'string') &&
      ['product', 'project'].includes(p.draft.target.kind) &&
      strings(p.components) &&
      strings(p.images) &&
      fields(p.params) &&
      fields(p.draft.values)
    )
      return p;
  } catch {
    return;
  }
  return undefined;
}
export function initialPipeline(project: string, action: string, hash: string, name: string): AutomationConfig {
  return {
    ...initialAutomation(project, project, 'build'),
    name,
    surface: 'build',
    missedRunGraceMinutes: 0,
    pluginAction: action,
    pluginHash: hash,
  };
}
export function authorized(plan: PipelinePlan | undefined, grant: ActionGrant | undefined) {
  return !!plan && !!grant?.token && grant.confirmed && grant.extraConfirmed === plan.deploy;
}
