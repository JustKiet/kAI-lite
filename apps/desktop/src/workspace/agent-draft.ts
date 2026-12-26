import type { AgentConnector, AgentRecord, Skill } from '../platform/workspace';

/** Which of a connector's tools an agent may use: all (including later ones), only the picked ones, or none. */
export type Access = 'all' | 'only' | 'none';
export interface ConnectorDraft { id: string; mode: Access; picked: string[] }

/** Everything on the agent page. It saves together with Save. */
export interface Draft {
  name: string;
  description: string;
  prompt: string;
  model: string;
  /** Empty means the model's default. */
  effort: string;
  /** Undefined means the model's default. */
  temperature: number | undefined;
  /** Empty means the model's default. */
  maxTokens: string;
  hidden: boolean;
  skills: string[];
  connectors: ConnectorDraft[];
}

export const draftFrom = (item: AgentRecord | undefined, skills: Skill[] = [], links: AgentConnector[] = []): Draft => ({
  name: item?.name ?? '',
  description: item?.description ?? '',
  prompt: item?.system_prompt ?? '',
  model: item?.model_name ?? '',
  effort: item?.reasoning_effort ?? '',
  temperature: item?.temperature ?? undefined,
  maxTokens: item?.max_tokens?.toString() ?? '',
  hidden: item?.hidden_from_members ?? false,
  skills: skills.map((skill) => skill.id),
  connectors: links.map((link) => ({
    id: link.connector.id,
    mode: link.enabled_tools == null ? 'all' : link.enabled_tools.length === 0 ? 'none' : 'only',
    picked: link.enabled_tools ?? [],
  })),
});

/** What the service stores: null for "all tools", an empty list for "none". */
export const toolsOf = (entry: ConnectorDraft): string[] | null =>
  entry.mode === 'all' ? null : entry.mode === 'none' ? [] : entry.picked;

const sameTools = (a: string[] | null, b: string[] | null) =>
  a === null || b === null ? a === b : a.length === b.length && a.every((tool) => b.includes(tool));

export interface Plan {
  addSkills: string[];
  removeSkills: string[];
  /** Connectors to attach, or whose tool access changed. */
  setConnectors: ConnectorDraft[];
  removeConnectors: string[];
}

/** The attachment calls that turn the saved agent into the draft. */
export function planAttachments(draft: Draft, base: Draft): Plan {
  return {
    addSkills: draft.skills.filter((id) => !base.skills.includes(id)),
    removeSkills: base.skills.filter((id) => !draft.skills.includes(id)),
    setConnectors: draft.connectors.filter((entry) => {
      const before = base.connectors.find((item) => item.id === entry.id);
      return !before || !sameTools(toolsOf(before), toolsOf(entry));
    }),
    removeConnectors: base.connectors.filter((entry) => !draft.connectors.some((item) => item.id === entry.id)).map((entry) => entry.id),
  };
}

/** How many things differ: shown as "2 unsaved changes". */
export function countChanges(draft: Draft, base: Draft, attachments = true) {
  const fields: (keyof Draft)[] = ['description', 'prompt', 'model', 'effort', 'temperature', 'hidden'];
  let count = fields.filter((field) => draft[field] !== base[field]).length;
  if (draft.name.trim() !== base.name) count += 1;
  if (draft.maxTokens.trim() !== base.maxTokens) count += 1;
  if (attachments) {
    const plan = planAttachments(draft, base);
    count += plan.addSkills.length + plan.removeSkills.length + plan.setConnectors.length + plan.removeConnectors.length;
  }
  return count;
}
