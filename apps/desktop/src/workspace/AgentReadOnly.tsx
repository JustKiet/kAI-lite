import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Divider } from '@astryxdesign/core/Divider';
import { Icon } from '@astryxdesign/core/Icon';
import { Layout, LayoutContent } from '@astryxdesign/core/Layout';
import { Link } from '@astryxdesign/core/Link';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { TextArea } from '@astryxdesign/core/TextArea';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Copy, MessageSquare } from 'lucide-react';
import { Fragment, useLayoutEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import type { Client } from '../platform/client';
import type { WorkspaceIdentity } from '../platform/session';
import type { AgentRecord, Skill } from '../platform/workspace';
import { PageHeader } from '../shell/Page';
import { ConnectBanner, ConnectorHeading, SkillList } from './AgentBlocks';
import { toolsOf, type ConnectorDraft } from './agent-draft';
import { modelName, needsAccount, type Attached, type ConnectorInfo, type ModelInfo } from './kit';
import { Block, Facts, ScopeLabel, useScopes } from './parts';
import { useDate, useText } from './text';

/** The instructions as a read-only text box, four lines tall until "Show all instructions". */
function ReadOnlyPrompt({ value }: { value: string }) {
  const t = useText();
  const area = useRef<HTMLTextAreaElement>(null);
  const [full, setFull] = useState(false);
  const [clamped, setClamped] = useState(false);
  const rows = full ? Math.min(40, Math.max(4, value.split('\n').length + Math.floor(value.length / 90))) : 4;

  // Measured while it is short: once it is open the box fits its text, so only the short state can tell.
  useLayoutEffect(() => {
    const element = area.current;
    if (!element || full) return;
    const measure = () => setClamped(element.scrollHeight > element.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [value, full]);

  return (
    <VStack gap={2}>
      <TextArea ref={area} label={t('instructions')} isLabelHidden isReadOnly rows={rows} value={value} />
      {clamped && (
        <HStack><Link aria-expanded={full} onClick={() => setFull(!full)}>{t(full ? 'ws.ro.showLess' : 'ws.ro.showAll')}</Link></HStack>
      )}
    </VStack>
  );
}

function ReadOnlyConnector({ connector, tools, onConnect }: { connector: ConnectorInfo; tools: string[] | null; onConnect: () => void }) {
  return (
    <VStack gap={3}>
      <ConnectorHeading connector={connector} name={connector.name} tools={tools} total={connector.tools?.length ?? 0} plain={tools === null} />
      {needsAccount(connector) && <ConnectBanner connector={connector} onConnect={onConnect} />}
    </VStack>
  );
}

/** An agent you can use but not change: a summary with read-only instructions, connectors and skills. */
export function AgentReadOnly({ client, identity, item, skills, links, models, attachmentsFailed, onConnect }: {
  client: Client; identity: WorkspaceIdentity; item: AgentRecord & { updated_at?: string | null }; skills: Skill[]; links: Attached[];
  models: ModelInfo[]; attachmentsFailed: boolean; onConnect: (connector: ConnectorInfo) => void;
}) {
  const t = useText();
  const date = useDate();
  const navigate = useNavigate();
  const cache = useQueryClient();
  const scopes = useScopes(identity);
  const info = models.find((model) => model.id === item.model_name);
  const duplicate = useMutation({
    mutationFn: () => client.duplicateAgent(item.id),
    onSuccess: async (created) => {
      await Promise.all([cache.invalidateQueries({ queryKey: ['workspace-agents'] }), cache.invalidateQueries({ queryKey: ['chat-agents'] })]);
      navigate(`/agents/${created.id}`);
    },
  });
  const updated = item.updated_at ? date(item.updated_at) : undefined;
  const managers = t(item.visibility === 'GROUP' ? 'ws.ro.managedGroup' : 'ws.ro.managedOrg');
  const asDraft = (link: Attached): ConnectorDraft => ({
    id: link.connector.id, mode: link.enabled_tools == null ? 'all' : link.enabled_tools.length ? 'only' : 'none', picked: link.enabled_tools ?? [],
  });

  return (
    <Layout
      height="fill"
      header={(
        <PageHeader crumbs={[{ label: t('workspaceAgents'), to: '/agents' }]} title={item.name}>
          <Button label={t('duplicateAgent')} variant="secondary" size="sm" icon={<Icon icon={Copy} />} isLoading={duplicate.isPending}
            isDisabled={duplicate.isPending} onClick={() => duplicate.mutate()} />
          {!item.hidden_from_members && (
            <Button label={t('startAgentChat')} variant="primary" size="sm" icon={<Icon icon={MessageSquare} />}
              href={`/chat?agent=${encodeURIComponent(item.id)}`} />
          )}
        </PageHeader>
      )}
      content={(
        <LayoutContent padding={6}>
          <VStack gap={6} maxWidth={760}>
            <Banner status="info" title={t('ws.readOnlyTitle')} description={t('ws.ro.text')} />
            {duplicate.isError && <Banner status="error" title={t('updateFailed')} role="alert" />}
            {item.description && <Text>{item.description}</Text>}
            <Facts label={t('ws.agent.model')} rows={[
              { label: t('visibility'), value: <ScopeLabel scopes={scopes} scope={item} plain /> },
              { label: t('agentModel'), value: info ? [modelName(info), info.provider].filter(Boolean).join(' · ') : item.model_name },
              { label: t('ws.ro.reasoning'), value: item.reasoning_effort
                ? (['minimal', 'low', 'medium', 'high'].includes(item.reasoning_effort) ? t(`ws.effort.${item.reasoning_effort}`) : item.reasoning_effort)
                : t('modelDefault') },
              { label: t('temperature'), value: item.temperature != null ? item.temperature.toFixed(2) : t('modelDefault') },
              { label: t('ws.model.maxOutput'), value: item.max_tokens != null ? t('ws.tokens', { value: item.max_tokens.toLocaleString(undefined) }) : t('modelDefault') },
              { label: t('ws.ro.managedBy'), value: updated ? t('ws.ro.updated', { who: managers, date: updated }) : managers },
            ]} />

            <Block title={t('instructions')} description={t('ws.ro.readOnly')}>
              <ReadOnlyPrompt value={item.system_prompt ?? ''} />
            </Block>

            <Block title={t('ws.ro.connectors')} description={t('ws.ro.connectorsText')}>
              {attachmentsFailed && <VStack role="alert"><Banner status="error" title={t('attachmentsUnavailable')} /></VStack>}
              {!attachmentsFailed && links.length === 0 && <Text color="secondary">{t('ws.ro.noConnectors')}</Text>}
              {links.length > 0 && (
                <VStack gap={4}>
                  {links.map((link, index) => (
                    <Fragment key={link.connector.id}>
                      {index > 0 && <Divider />}
                      <ReadOnlyConnector connector={link.connector} tools={toolsOf(asDraft(link))} onConnect={() => onConnect(link.connector)} />
                    </Fragment>
                  ))}
                </VStack>
              )}
            </Block>

            <Block title={t('workspaceSkills')} description={t('ws.ro.skillsText')}>
              {!attachmentsFailed && skills.length === 0 && <Text color="secondary">{t('ws.ro.noSkills')}</Text>}
              {skills.length > 0 && <SkillList label={t('workspaceSkills')} skills={skills} />}
            </Block>
          </VStack>
        </LayoutContent>
      )}
    />
  );
}
