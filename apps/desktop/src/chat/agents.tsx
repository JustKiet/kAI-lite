import { Icon } from '@astryxdesign/core/Icon';
import { Selector } from '@astryxdesign/core/Selector';
import { useQuery } from '@tanstack/react-query';
import { Bot, Folder, FolderOpen } from 'lucide-react';
import { useIntl } from 'react-intl';
import type { Agent, Client, Project } from '../platform/client';
import type { Scope } from '../platform/workspace';

const defaultKey = '__default';
const noProjectKey = '__none';

/** The agent list and its model catalog, shared by the picker and the composer. */
export function useAgents(client: Client, agentId?: string) {
  const agents = useQuery({ queryKey: ['chat-agents'], queryFn: client.agents });
  const models = useQuery({ queryKey: ['chat-models'], queryFn: client.models, enabled: Boolean(agents.data?.length) });
  const chosen = agents.data?.find((agent) => agent.id === agentId);

  function summary(agent: Agent) {
    const model = models.data?.find((item) => item.id === agent.model_name);
    const effort = agent.reasoning_effort && model?.reasoning_effort_levels.includes(agent.reasoning_effort)
      ? agent.reasoning_effort : model?.default_reasoning_effort;
    return [model?.display_name || agent.model_name, model?.supports_reasoning_effort ? effort : undefined]
      .filter(Boolean).join(' · ');
  }

  return { agents, models, chosen, summary };
}

/** The visibility an agent record may carry; the chat list type does not declare it. */
function scopeLabel(agent: Agent, t: (id: string) => string) {
  const visibility = (agent as Agent & Partial<Scope>).visibility;
  if (visibility === 'ORG') return t('chat.scope.org');
  if (visibility === 'GROUP') return t('chat.scope.group');
  if (visibility === 'PERSONAL') return t('chat.scope.personal');
}

/** Names the agent for this chat and opens the list of agents above it, each with its model and who it belongs to. */
export function AgentPicker({ client, agentId, onChange, isDisabled }: {
  client: Client;
  agentId?: string;
  onChange: (agentId?: string) => void;
  isDisabled?: boolean;
}) {
  const intl = useIntl();
  const t = (id: string) => intl.formatMessage({ id });
  const { agents, chosen, summary } = useAgents(client, agentId);
  const name = chosen?.name ?? t('chat.defaultAgentName');
  const options = [
    { value: defaultKey, label: t('chat.defaultAgentName'), description: t('chat.defaultAgentHint'), icon: <Icon icon={Bot} size="sm" /> },
    ...(agents.data ?? []).map((agent) => ({
      value: agent.id,
      label: agent.name,
      description: [summary(agent), scopeLabel(agent, t)].filter(Boolean).join(' · ') || undefined,
      icon: <Icon icon={Bot} size="sm" />,
    })),
  ];
  return (
    <Selector label={intl.formatMessage({ id: 'chat.agentFor' }, { name })} isLabelHidden variant="ghost" size="sm" placement="above"
      startIcon={<Icon icon={Bot} size="sm" />} options={options} value={agentId ?? defaultKey}
      onChange={(next) => onChange(next === defaultKey ? undefined : next)}
      isDisabled={isDisabled} isLoading={agents.isPending}
      status={agents.isError ? { type: 'error', message: t('agentsUnavailable') } : undefined} statusVariant="tooltip"
      // A failed list is asked for again when the person opens the picker.
      onClick={() => { if (agents.isError) void agents.refetch(); }} />
  );
}

/** The project a new chat is filed under. Hidden when the person has no projects. */
export function ProjectPicker({ projects, projectId, onChange, isDisabled }: {
  projects: Project[];
  projectId?: string;
  onChange: (projectId?: string) => void;
  isDisabled?: boolean;
}) {
  const intl = useIntl();
  const t = (id: string) => intl.formatMessage({ id });
  if (!projects.length) return null;
  const current = projects.find((project) => project.id === projectId);
  const name = current?.name ?? t('noProject');
  const options = [
    { value: noProjectKey, label: t('noProject'), icon: <Icon icon={Folder} size="sm" /> },
    ...projects.map((project) => ({ value: project.id, label: project.name, icon: <Icon icon={FolderOpen} size="sm" /> })),
  ];
  return (
    <Selector label={intl.formatMessage({ id: 'chat.projectFor' }, { name })} isLabelHidden variant="ghost" size="sm" placement="above"
      startIcon={<Icon icon={current ? FolderOpen : Folder} size="sm" />} options={options} value={projectId ?? noProjectKey}
      onChange={(next) => onChange(next === noProjectKey ? undefined : next)} isDisabled={isDisabled} />
  );
}
