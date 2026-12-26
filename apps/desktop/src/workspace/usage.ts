import { useQuery } from '@tanstack/react-query';
import type { Client } from '../platform/client';
import type { AgentConnector, AgentRecord, Skill } from '../platform/workspace';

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
      const found = new Set<string>();
      let next = 0;
      async function worker() {
        while (next < list!.length) {
          const agent = list![next++];
          try {
            const attached = kind === 'skill' ? await client.agentSkills(agent.id) : await client.agentConnectors(agent.id);
            const used = kind === 'skill'
              ? (attached as Skill[]).some((skill) => skill.id === target)
              : (attached as AgentConnector[]).some((link) => link.connector.id === target);
            if (used) found.add(agent.id);
          } catch {
            // An agent the person can no longer read simply isn't counted.
          }
        }
      }
      await Promise.all(Array.from({ length: Math.min(4, list!.length) }, worker));
      return list!.filter((agent) => found.has(agent.id));
    },
  });
  return {
    agents: usage.data as AgentRecord[] | undefined,
    pending: agents.isPending || (Boolean(list) && usage.isPending),
    failed: agents.isError || usage.isError,
  };
}
