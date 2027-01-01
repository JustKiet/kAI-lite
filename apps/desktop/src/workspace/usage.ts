import { useQuery } from '@tanstack/react-query';
import type { Client } from '../platform/client';
import type { AgentConnector, Skill } from '../platform/workspace';

/**
 * Which agents use a skill or a connector. The server has no "used by" endpoint, so this reads each visible
 * agent's attachments (four at a time) and keeps the agents that include the item. The result is cached for
 * 30 seconds and refreshed when an agent's attachments change.
 */
export function useAgentUsage(client: Client, kind: 'skill' | 'connector', target: string | undefined) {
  const agents = useQuery({
    queryKey: ['workspace-agents', 'visible'], queryFn: () => client.workspaceAgents(), enabled: Boolean(target),
  });
  const list = agents.data;
  const usage = useQuery({
    queryKey: ['workspace-usage', kind, target, list?.map((agent) => agent.id)],
    enabled: Boolean(target && list),
    staleTime: 30_000,
    queryFn: async () => {
      const found = new Map<string, string[]>();
      let incomplete = false;
      let next = 0;
      async function worker() {
        while (next < list!.length) {
          const agent = list![next++];
          try {
            if (kind === 'skill') {
              const skills: Skill[] = await client.agentSkills(agent.id);
              if (skills.some((skill) => skill.id === target)) found.set(agent.id, []);
            } else {
              const links: AgentConnector[] = await client.agentConnectors(agent.id);
              const link = links.find((entry) => entry.connector.id === target);
              if (link) found.set(agent.id, link.enabled_tools ?? []);
            }
          } catch {
            incomplete = true;
          }
        }
      }
      await Promise.all(Array.from({ length: Math.min(4, list!.length) }, worker));
      return { agents: list!.filter((agent) => found.has(agent.id)), grants: found, incomplete };
    },
  });
  return {
    agents: usage.data?.agents,
    grants: usage.data?.grants,
    incomplete: usage.data?.incomplete,
    pending: agents.isPending || (Boolean(list) && usage.isPending),
    failed: agents.isError || usage.isError,
  };
}
