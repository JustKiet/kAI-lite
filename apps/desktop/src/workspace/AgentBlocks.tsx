import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { Collapsible, CollapsibleGroup } from '@astryxdesign/core/Collapsible';
import { DropdownMenu } from '@astryxdesign/core/DropdownMenu';
import { Grid } from '@astryxdesign/core/Grid';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { Link } from '@astryxdesign/core/Link';
import { List, ListItem } from '@astryxdesign/core/List';
import { Outline } from '@astryxdesign/core/Outline';
import { RadioList, RadioListItem } from '@astryxdesign/core/RadioList';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Selector } from '@astryxdesign/core/Selector';
import { Slider } from '@astryxdesign/core/Slider';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { Switch } from '@astryxdesign/core/Switch';
import { Text } from '@astryxdesign/core/Text';
import { VisuallyHidden } from '@astryxdesign/core/VisuallyHidden';
import { TextArea } from '@astryxdesign/core/TextArea';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Plug, Plus, Sparkle, X } from 'lucide-react';
import { useState, type ReactNode, type RefObject } from 'react';
import type { WorkspaceIdentity } from '../platform/session';
import { displayToolName, matchesToolName } from '../platform/toolName';
import type { AgentRecord, Scope, Skill } from '../platform/workspace';
import { toolsOf, type Access, type ConnectorDraft, type Draft } from './agent-draft';
import { ConnectionLabel, Block, Facts, ScopeLabel, StatusLabel, rowsFor, toolsText, useScopes } from './parts';
import { connectorIcon, formatTokens, modelName, needsAccount, type ConnectorInfo, type ModelInfo } from './kit';
import { ScopePicker } from './shared';
import { useText } from './text';

export type Patch = (change: Partial<Draft>) => void;

/* ---------- the section outline ---------- */

export const SECTIONS = ['identity', 'model', 'instructions', 'connectors', 'skills', 'sharing'] as const;
type SectionId = (typeof SECTIONS)[number];
const anchor = (id: SectionId) => `agent-${id}`;

/** Identity, Model, Instructions, Connectors, Skills, Sharing: jumps to a section and follows the scroll of `scroller`. */
export function SectionOutline({ scroller }: { scroller: RefObject<HTMLElement | null> }) {
  const t = useText();
  return (
    <Outline
      label={t('ws.agent.sections')}
      density="compact"
      scrollContainerRef={scroller}
      items={SECTIONS.map((id) => ({ id: anchor(id), label: t(`ws.agent.${id}`), level: 2 as const }))}
    />
  );
}

/** A banner that says an attachment list could not load, with Try again. */
function Unavailable({ retry, title }: { retry: () => void; title: string }) {
  const t = useText();
  return (
    <VStack role="alert">
      <Banner status="error" title={title} endContent={<Button label={t('retry')} size="sm" variant="secondary" onClick={retry} />} />
    </VStack>
  );
}

interface BlockProps { draft: Draft; patch: Patch }

/* ---------- Identity ---------- */

export function IdentityBlock({ draft, patch, autoFocus, submit }: BlockProps & { autoFocus?: boolean; submit: () => void }) {
  const t = useText();
  return (
    <Block id={anchor('identity')} first title={t('ws.agent.identity')} description={t('ws.agent.identityText')}>
      <VStack gap={4}>
        <TextInput label={t('name')} hasAutoFocus={autoFocus} value={draft.name} onChange={(name) => patch({ name: name.slice(0, 255) })}
          onEnter={submit} />
        <TextArea label={t('description')} rows={rowsFor(draft.description, 2, 8)} value={draft.description}
          onChange={(description) => patch({ description })} />
      </VStack>
    </Block>
  );
}

/* ---------- Model ---------- */

const levels = ['minimal', 'low', 'medium', 'high'];

export function maxTokensProblem(value: string, base: string, model?: ModelInfo) {
  const text = value.trim();
  if (!text) return base ? 'ws.max.required' : undefined;
  if (!/^\d+$/.test(text) || Number(text) < 1) return 'ws.max.invalid';
  if (model?.max_output_tokens && Number(text) > model.max_output_tokens) return 'ws.max.tooBig';
  return undefined;
}

export function ModelBlock({ draft, patch, base, models, modelsFailed, retryModels, submit }: BlockProps & {
  base: Draft; models: ModelInfo[]; modelsFailed: boolean; retryModels: () => void; submit: () => void;
}) {
  const t = useText();
  const info = models.find((model) => model.id === draft.model);
  const efforts = info?.supports_reasoning_effort ? info.reasoning_effort_levels : [];
  const options = [
    ...models.map((model) => ({
      value: model.id, label: modelName(model),
      description: [model.provider, model.id !== modelName(model) ? model.id : undefined].filter(Boolean).join(' · ') || undefined,
    })),
    ...(draft.model && !info ? [{ value: draft.model, label: draft.model }] : []),
  ];
  const fallback = info?.default_temperature ?? 1;
  const range = { min: info?.temperature_min ?? 0, max: info?.temperature_max ?? 2 };
  const temperature = draft.temperature ?? fallback;
  const supportsTemperature = info?.supports_temperature !== false;
  const problem = maxTokensProblem(draft.maxTokens, base.maxTokens, info);
  const yes = (value: boolean) => t(value ? 'ws.yes' : 'ws.no');
  const rows = [
    ...(info?.context_window ? [{ label: t('ws.model.context'), value: t('ws.tokens', { value: formatTokens(info.context_window) }) }] : []),
    ...(info?.max_output_tokens ? [{ label: t('ws.model.maxOutput'), value: t('ws.tokens', { value: formatTokens(info.max_output_tokens) }) }] : []),
    ...(info?.status ? [{
      label: t('ws.model.status'),
      value: info.status === 'active' ? <StatusLabel variant="success" label={t('ws.model.active')} /> : info.status,
    }] : []),
    ...(typeof info?.supports_vision === 'boolean' ? [{ label: t('ws.model.vision'), value: yes(info.supports_vision) }] : []),
    ...(typeof info?.supports_tool_use === 'boolean' ? [{ label: t('ws.model.tools'), value: yes(info.supports_tool_use) }] : []),
  ];
  const marks = [
    { value: range.min, label: String(range.min) },
    ...(supportsTemperature && fallback > range.min && fallback < range.max
      ? [{ value: fallback, label: t('ws.temp.default', { value: fallback.toFixed(2) }) }] : []),
    { value: range.max, label: String(range.max) },
  ];

  return (
    <Block id={anchor('model')} title={t('ws.agent.model')} description={t('ws.agent.modelText')}>
      {modelsFailed && <Unavailable title={t('modelsUnavailable')} retry={retryModels} />}
      <VStack gap={6}>
        <VStack maxWidth={424}>
          <Selector label={t('agentModel')} startIcon={<Icon icon={Sparkle} />} placeholder={t('chooseModel')}
            options={options} value={draft.model || undefined} onChange={(model) => patch({ model: model ?? '', effort: '' })} />
        </VStack>

        {rows.length > 0 && <Facts label={t('ws.agent.model')} rows={rows} />}

        {efforts.length > 0 && (
          <VStack gap={2}>
            <Text type="label">{t('reasoningEffort')}</Text>
            <HStack>
              <SegmentedControl label={t('reasoningEffort')} value={draft.effort || info?.default_reasoning_effort || ''}
                onChange={(effort) => patch({ effort })}>
                {efforts.map((level) => (
                  <SegmentedControlItem key={level} value={level}
                    label={levels.includes(level) ? t(`ws.effort.${level}`) : level.charAt(0).toUpperCase() + level.slice(1)} />
                ))}
              </SegmentedControl>
            </HStack>
            <Text type="supporting" color="secondary">{t('ws.effort.hint')}</Text>
          </VStack>
        )}

        <VStack gap={2} maxWidth={424}>
          <Slider label={t('temperature')} min={range.min} max={range.max} step={0.05} value={temperature}
            valueDisplay="text" formatValue={(value: number) => value.toFixed(2)} marks={marks} isDisabled={!supportsTemperature}
            description={supportsTemperature ? undefined : t('ws.temp.unsupported')}
            onChange={(value: number) => patch({ temperature: Math.round(value * 100) / 100 })} />
          {supportsTemperature && temperature !== fallback && (
            <HStack><Link onClick={() => patch({ temperature: fallback })}>{t('ws.temp.reset', { value: fallback.toFixed(2) })}</Link></HStack>
          )}
        </VStack>

        <VStack maxWidth={320}>
          <TextInput label={t('ws.max.label')} inputMode="numeric" placeholder={t('modelDefault')} value={draft.maxTokens}
            onChange={(maxTokens) => patch({ maxTokens })} onEnter={submit}
            description={problem ? undefined : t('ws.max.hint')}
            status={problem ? { type: 'error', message: t(problem, { max: info?.max_output_tokens?.toLocaleString() ?? '' }) } : undefined} />
        </VStack>
      </VStack>
    </Block>
  );
}

/* ---------- Instructions ---------- */

export function InstructionsBlock({ draft, patch }: BlockProps) {
  const t = useText();
  return (
    <Block id={anchor('instructions')} title={t('instructions')} description={t('ws.agent.instructionsText')}>
      <VStack gap={2}>
        <TextArea label={t('instructions')} isLabelHidden rows={rowsFor(draft.prompt, 8, 24)} value={draft.prompt}
          onChange={(prompt) => patch({ prompt })} />
        <HStack hAlign="end"><Text type="supporting" color="secondary" hasTabularNumbers>{t('ws.chars', { count: draft.prompt.length })}</Text></HStack>
      </VStack>
    </Block>
  );
}

/* ---------- Connectors ---------- */

/** "Connect Jira" when the person has not connected their own account yet. */
export function ConnectBanner({ connector, onConnect }: { connector: ConnectorInfo; onConnect: () => void }) {
  const t = useText();
  const expired = connector.auth_status !== 'needs_auth';
  return (
    <Banner status="warning"
      title={t(expired ? 'ws.connectBanner.expiredTitle' : 'ws.connectBanner.missingTitle', { name: connector.name })}
      description={t(expired ? 'ws.connectBanner.expiredText' : 'ws.connectBanner.missingText')}
      endContent={<Button label={t(expired ? 'ws.reconnectName' : 'ws.connectName', { name: connector.name })} size="sm" variant="secondary" onClick={onConnect} />} />
  );
}

/** A connector's icon and name, then its connection and what the agent may use from it. */
export function ConnectorHeading({ connector, name, tools, total, plain }: {
  connector?: ConnectorInfo; name: string; tools: string[] | null; total: number; plain?: boolean;
}) {
  const t = useText();
  return (
    <HStack gap={3} vAlign="center">
      <Icon icon={connector ? connectorIcon(connector) : Plug} color="secondary" />
      <VStack gap={1}>
        <Text weight="medium">{name}</Text>
        <HStack gap={2} vAlign="center" wrap="wrap">
          {connector?.is_builtin && !connector.builtin_key?.startsWith('composio:') && <Text type="supporting" color="secondary">{t('ws.conn.builtIn')}</Text>}
          {connector && <ConnectionLabel connector={connector} quiet />}
          <Text type="supporting" color="secondary">{toolsText(t, tools, total, plain)}</Text>
        </HStack>
      </VStack>
    </HStack>
  );
}

function ConnectorRow({ entry, connector, change, remove, onConnect }: {
  entry: ConnectorDraft; connector: ConnectorInfo | undefined;
  change: (next: Partial<ConnectorDraft>) => void; remove: () => void; onConnect: (connector: ConnectorInfo) => void;
}) {
  const t = useText();
  const name = connector?.name ?? entry.id;
  const [filter, setFilter] = useState('');
  const market = connector?.builtin_key?.startsWith('composio:');
  const known = (connector?.tools ?? []).map((tool) => tool.name);
  const tools = [...new Set([...known, ...entry.picked])];
  const picked = new Set(entry.picked);
  const allSelected = known.every((tool) => picked.has(tool));

  function choose(mode: Access) {
    change({ mode, picked: mode === 'only' && entry.picked.length === 0 ? known : entry.picked });
  }

  return (
    <Collapsible value={entry.id} trigger={<ConnectorHeading connector={connector} name={name} tools={toolsOf(entry)} total={known.length} />}>
      <VStack gap={4} paddingBlockStart={2}>
        {!market && connector && needsAccount(connector) && <ConnectBanner connector={connector} onConnect={() => onConnect(connector)} />}
        {market && <Text type="supporting">{t('ws.market.access')}</Text>}
        {market ? (
          known.length > 0 && (
            <CheckboxInput label={t('ws.market.selectAll', { count: known.length })}
              value={allSelected || (picked.size ? 'indeterminate' : false)}
              onChange={(on) => change({ mode: 'only', picked: on ? known : [] })} />
          )
        ) : (
          <RadioList label={t('ws.access.label', { name })} value={entry.mode} onChange={(mode) => choose(mode as Access)}>
            <RadioListItem value="all" label={t('ws.access.all')} />
            <RadioListItem value="only" label={t('ws.access.only')} />
            <RadioListItem value="none" label={t('ws.access.none')} />
          </RadioList>
        )}
        {market && tools.length > 8 &&
          <TextInput label={t('ws.market.filter')} value={filter} onChange={setFilter} />}
        {(market || entry.mode === 'only') && (
          <Grid columns={{ minWidth: 224 }} gap={2}>
            {tools.filter((tool) => matchesToolName(tool, filter)).map((tool) => (
              <VStack key={tool} style={{ minWidth: 0, overflowWrap: 'anywhere', whiteSpace: 'normal' }}>
                <CheckboxInput label={displayToolName(tool)} value={picked.has(tool)}
                  onChange={(on) => change({ mode: 'only', picked: on ? [...entry.picked, tool] : entry.picked.filter((item) => item !== tool) })} />
              </VStack>
            ))}
          </Grid>
        )}
        <HStack>
          <Button label={t('ws.removeFromAgent')} variant="ghost" size="sm" icon={<Icon icon={X} />} onClick={remove} />
        </HStack>
      </VStack>
    </Collapsible>
  );
}

export function ConnectorsBlock({ draft, patch, catalog, known, open, setOpen, onConnect, failed, retry }: BlockProps & {
  catalog: ConnectorInfo[]; known: Map<string, ConnectorInfo>; open: Set<string>; setOpen: (next: Set<string>) => void;
  onConnect: (connector: ConnectorInfo) => void; failed: boolean; retry: () => void;
}) {
  const t = useText();
  const available = catalog.filter((item) => !draft.connectors.some((entry) => entry.id === item.id));
  return (
    <Block id={anchor('connectors')} title={t('ws.agent.connectors')} description={t('ws.agent.connectorsText')}>
      {failed && <Unavailable title={t('attachmentsUnavailable')} retry={retry} />}
      {draft.connectors.length > 0 && (
        <CollapsibleGroup type="multiple" hasDividers value={[...open]}
          onChange={(next) => setOpen(new Set(Array.isArray(next) ? next : next ? [next] : []))}>
          {draft.connectors.map((entry) => (
            <ConnectorRow key={entry.id} entry={entry} connector={known.get(entry.id)} onConnect={onConnect}
              change={(next) => patch({ connectors: draft.connectors.map((item) => item.id === entry.id ? { ...item, ...next } : item) })}
              remove={() => patch({ connectors: draft.connectors.filter((item) => item.id !== entry.id) })} />
          ))}
        </CollapsibleGroup>
      )}
      <AddMenu label={t('ws.addConnector', { count: available.length })} isDisabled={failed || available.length === 0}
        items={available.map((item) => ({
          id: item.id, label: item.name, icon: connectorIcon(item), description: item.is_builtin && !item.builtin_key?.startsWith('composio:') ? t('ws.conn.builtIn') : undefined,
          onClick: () => { patch({ connectors: [...draft.connectors, { id: item.id, mode: item.builtin_key?.startsWith('composio:') ? 'only' : 'all', picked: [] }] }); setOpen(new Set([...open, item.id])); },
        }))} />
    </Block>
  );
}

function AddMenu({ label, items, isDisabled }: {
  label: string; isDisabled?: boolean;
  items: { id: string; label: string; icon: typeof Plug; description?: string; onClick: () => void }[];
}) {
  return (
    <HStack>
      <DropdownMenu button={{ label, variant: 'secondary', size: 'sm', icon: <Icon icon={Plus} />, isDisabled }} items={items} />
    </HStack>
  );
}

/* ---------- Skills ---------- */

type SkillLine = Pick<Skill, 'display_name' | 'name' | 'description'>;

/** The attached skills as rows: name and command, what it does, and Remove when the agent can be changed. */
export function SkillList({ label, skills, onRemove }: { label: string; skills: (SkillLine & { id: string })[]; onRemove?: (id: string) => void }) {
  const t = useText();
  return (
    <List hasDividers edge="flush" header={<VisuallyHidden>{label}</VisuallyHidden>}>
      {skills.map((skill) => (
        <ListItem key={skill.id} itemKey={skill.id}
          startContent={<Icon icon={Sparkle} color="secondary" />}
          label={(
            <HStack gap={2} vAlign="center">
              <Text weight="medium">{skill.display_name}</Text>
              <Text type="supporting" color="secondary">/{skill.name}</Text>
            </HStack>
          )}
          description={skill.description || undefined}
          endContent={onRemove && (
            <IconButton label={t('ws.removeName', { name: skill.display_name })} icon={<Icon icon={X} />} size="sm" variant="ghost"
              onClick={() => onRemove(skill.id)} />
          )} />
      ))}
    </List>
  );
}

export function SkillsBlock({ draft, patch, catalog, known, failed, retry }: BlockProps & {
  catalog: Skill[]; known: Map<string, Skill>; failed: boolean; retry: () => void;
}) {
  const t = useText();
  const available = catalog.filter((item) => !draft.skills.includes(item.id));
  return (
    <Block id={anchor('skills')} title={t('workspaceSkills')} description={t('ws.agent.skillsText')}>
      {failed && <Unavailable title={t('attachmentsUnavailable')} retry={retry} />}
      {draft.skills.length > 0 && (
        <SkillList label={t('workspaceSkills')}
          skills={draft.skills.map((id) => ({ ...(known.get(id) ?? { display_name: id, name: id, description: '' }), id }))}
          onRemove={(id) => patch({ skills: draft.skills.filter((item) => item !== id) })} />
      )}
      <AddMenu label={t('ws.addSkill')} isDisabled={failed || available.length === 0}
        items={available.map((item) => ({
          id: item.id, label: item.display_name, icon: Sparkle, description: `/${item.name}`,
          onClick: () => patch({ skills: [...draft.skills, item.id] }),
        }))} />
    </Block>
  );
}

/* ---------- Sharing ---------- */

export function SharingBlock({ draft, patch, item, identity, scope, setScope, editable }: BlockProps & {
  item?: AgentRecord; identity: WorkspaceIdentity; scope: Scope; setScope: (scope: Scope) => void; editable: boolean;
}) {
  const t = useText();
  const scopes = useScopes(identity);
  let body: ReactNode;
  if (item) {
    body = (
      <>
        <Facts label={t('ws.sharing')} rows={[{ label: t('visibility'), value: <ScopeLabel scopes={scopes} scope={item} plain /> }]} />
        <Text color="secondary">{t('ws.agent.sharingSet')}</Text>
        {editable && item.visibility !== 'PERSONAL' && (
          <Switch label={t('ws.hiddenFromMembers')} description={t('ws.hiddenFromMembersHint')} value={draft.hidden}
            onChange={(hidden) => patch({ hidden })} />
        )}
      </>
    );
  } else {
    body = (
      <VStack maxWidth={424}>
        <ScopePicker identity={identity} scope={scope} change={setScope} description={t('ws.scopeLocked')} />
      </VStack>
    );
  }
  return (
    <Block id={anchor('sharing')} title={t('ws.sharing')} description={t('ws.agent.sharingText')}>
      {body}
    </Block>
  );
}
