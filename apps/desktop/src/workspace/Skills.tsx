import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { CodeBlock } from '@astryxdesign/core/CodeBlock';
import { Collapsible } from '@astryxdesign/core/Collapsible';
import { FileInput } from '@astryxdesign/core/FileInput';
import { FormLayout } from '@astryxdesign/core/FormLayout';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { Layout, LayoutContent } from '@astryxdesign/core/Layout';
import { Link } from '@astryxdesign/core/Link';
import { List, ListItem } from '@astryxdesign/core/List';
import { Markdown, type MarkdownComponents } from '@astryxdesign/core/Markdown';
import { MoreMenu } from '@astryxdesign/core/MoreMenu';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { Switch } from '@astryxdesign/core/Switch';
import { Text } from '@astryxdesign/core/Text';
import { TextArea } from '@astryxdesign/core/TextArea';
import { TextInput } from '@astryxdesign/core/TextInput';
import { VisuallyHidden } from '@astryxdesign/core/VisuallyHidden';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Download, EyeOff, FileArchive, FileText, Slash, Sparkle, Trash2 } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router';
import { externalUrl, openExternal } from '../chat/Sources';
import { storageRequest, type Client } from '../platform/client';
import type { Scope, Skill, SkillFile } from '../platform/workspace';
import { PageHeader, ListDetail } from '../shell/Page';
import { useShell } from '../shell/store';
import { toast } from '../shell/toast';
import { DetailFailed, DetailMessage, DetailSkeleton, ListPane, groupByScope } from './layout';
import { Block, Marker, NewButton, ScopeLabel, rowsFor, useScopes } from './parts';
import { DeleteDialog, ScopePicker, personalScope, type WorkspaceProps } from './shared';
import { formatBytes, useText } from './text';
import { useAgentUsage } from './usage';

type Props = WorkspaceProps & { client: Client };
const key = ['workspace-skills'];
const SLUG = /^[a-z0-9][a-z0-9-]{0,62}[a-z0-9]$/;

interface Template { display: string; name: string; description: string; instructions: string; allowed: string }

export function Skills({ client, identity }: Props) {
  const t = useText();
  const navigate = useNavigate();
  const location = useLocation();
  const { id } = useParams();
  const create = id === 'new';
  const visible = useQuery({ queryKey: [...key, 'visible'], queryFn: () => client.skills() });
  const managed = useQuery({ queryKey: [...key, 'managed'], queryFn: () => client.skills(true) });
  const detail = useQuery({ queryKey: [...key, 'detail', id], queryFn: () => client.skill(id!), enabled: Boolean(id && !create) });
  const rows = [...new Map([...(visible.data ?? []), ...(managed.data ?? [])].map((item) => [item.id, item])).values()];

  useEffect(() => {
    useShell.getState().setNewItem(() => navigate('/skills/new'));
    return () => useShell.getState().setNewItem(undefined);
  }, [navigate]);

  const sections = groupByScope(t, identity, rows, (item) => ({
    id: item.id, to: `/skills/${encodeURIComponent(item.id)}`, icon: Sparkle, title: item.display_name, detail: `/${item.name}`,
    trailing: (item.source_type === 'zip' || item.hidden_from_members) ? (
      <HStack gap={2} vAlign="center">
        {item.source_type === 'zip' && <Marker icon={FileArchive} label={t('ws.skills.zipBadge')} />}
        {item.hidden_from_members && <Marker icon={EyeOff} label={t('ws.hidden')} />}
      </HStack>
    ) : undefined,
  }));
  const bare = <PageHeader title={t('workspaceSkills')} />;
  const named = (title: string) => <PageHeader crumbs={[{ label: t('workspaceSkills'), to: '/skills' }]} title={title} />;
  const known = id ? rows.find((item) => item.id === id)?.display_name : undefined;
  const template = (location.state as { template?: Template } | null)?.template;

  let pane;
  if (!id) {
    pane = <DetailMessage header={bare} icon={Sparkle} title={t('ws.skills.selectTitle')}>{t('selectSkill')}</DetailMessage>;
  } else if (create) {
    pane = <SkillEditor key={location.key} client={client} identity={identity} editable template={template} />;
  } else if (detail.data && !managed.isPending) {
    pane = <SkillEditor key={detail.data.id} client={client} identity={identity} item={detail.data}
      editable={Boolean(managed.data?.some((item) => item.id === id))} />;
  } else if (detail.isError) {
    pane = <DetailFailed header={named(known || t('workspaceSkills'))} retry={() => void detail.refetch()} />;
  } else {
    pane = <DetailSkeleton header={named(known || t('loading'))} label={t('loading')} />;
  }

  return (
    <ListDetail
      listLabel={t('workspaceSkills')}
      saveId="skills"
      list={(
        <ListPane
          title={t('workspaceSkills')}
          count={rows.length}
          sections={sections}
          selected={create ? undefined : id}
          pending={visible.isPending}
          failed={visible.isError}
          retry={() => void visible.refetch()}
          empty={{ icon: Sparkle, title: t('ws.skills.emptyTitle'), text: t('ws.skills.emptyText') }}
          actions={(
            <NewButton label={t('newSkill')} href="/skills/new" />
          )}
        />
      )}
    >
      {pane}
    </ListDetail>
  );
}

function bodyText(markdown: string) {
  return markdown.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '').replace(/^\r?\n/, '');
}

const splitTools = (value: string) => value.split(',').map((entry) => entry.trim()).filter(Boolean);

function SkillEditor({ client, identity, item, editable, template }: {
  client: Client; identity: WorkspaceProps['identity']; item?: Skill; editable: boolean; template?: Template;
}) {
  const t = useText();
  const scopes = useScopes(identity);
  const cache = useQueryClient();
  const navigate = useNavigate();
  const [archive, setArchive] = useState<File>();
  const importing = !item && Boolean(archive);
  const baseline = item ? bodyText(item.skill_md ?? '') : '';
  const [scope, setScope] = useState<Scope>(item ?? personalScope);
  const [name, setName] = useState(item?.name ?? template?.name ?? '');
  const [display, setDisplay] = useState(item?.display_name ?? template?.display ?? '');
  const [description, setDescription] = useState(item?.description ?? template?.description ?? '');
  const [instructions, setInstructions] = useState(item ? baseline.trimEnd() : template?.instructions ?? '');
  const [allowed, setAllowed] = useState(item?.allowed_tools?.join(', ') ?? template?.allowed ?? '');
  const [hidden, setHidden] = useState(item?.hidden_from_members ?? false);
  const [view, setView] = useState<'edit' | 'preview'>('edit');
  const [confirming, setConfirming] = useState(false);
  const upload = useRef<{ file: File; id: string; url: string; stored: boolean } | undefined>(undefined);

  // A package that was just chosen names the skill until the person types a name of their own.
  useEffect(() => {
    if (archive) setDisplay((current) => current || archive.name.replace(/\.zip$/i, ''));
  }, [archive]);

  const change = useMutation({
    mutationFn: async () => {
      if (importing) {
        if (!archive || !archive.name.toLowerCase().endsWith('.zip') || !archive.size) throw new Error('Invalid skill archive');
        if (upload.current?.file !== archive) {
          const result = await client.reserveSkill();
          upload.current = { file: archive, id: result.upload_id, url: result.upload_url, stored: false };
        }
        if (!upload.current.stored) {
          try {
            const response = await storageRequest(upload.current.url, { method: 'PUT', body: archive });
            await response.body?.cancel();
            upload.current.stored = true;
          } catch (error) {
            upload.current = undefined;
            throw error;
          }
        }
        return client.confirmSkill(upload.current.id, display.trim(), scope);
      }
      return client.saveSkill(item?.id, {
        name: item ? undefined : name.trim(), display_name: display.trim(), description, instructions,
        allowed_tools: splitTools(allowed),
        ...(item ? { hidden_from_members: item.visibility !== 'PERSONAL' ? hidden : undefined } : scope),
      });
    },
    onSuccess: (saved) => {
      void cache.invalidateQueries({ queryKey: key });
      toast({ tone: 'success', title: t('workspaceSaved'), description: saved.display_name });
      if (!item) {
        setArchive(undefined);
        navigate(`/skills/${saved.id}`, { replace: true });
      }
    },
    onError: () => void cache.invalidateQueries({ queryKey: [...key, 'managed'] }),
  });

  const nameError = !item && !importing && name && !SLUG.test(name.trim()) ? t('ws.skills.commandInvalid') : undefined;
  const ready = Boolean(display.trim() && (importing ? archive : name.trim() && !nameError && description.trim()));
  const submit = () => { if (editable && ready && !change.isPending) change.mutate(); };

  function duplicate() {
    if (!item) return;
    if (item.source_type === 'zip') toast({ tone: 'info', title: t('ws.skills.zipDuplicate') });
    navigate('/skills/new', {
      state: {
        template: {
          display: t('ws.copyOf', { name: item.display_name }), name: `${item.name}-copy`.slice(0, 64).replace(/-+$/, ''),
          description: item.description, instructions: baseline, allowed: item.allowed_tools?.join(', ') ?? '',
        } satisfies Template,
      },
    });
  }

  const front = [
    '---', `name: ${name.trim() || '…'}`, `description: ${description}`,
    ...(splitTools(allowed).length ? [`allowed-tools: ${splitTools(allowed).join(', ')}`] : []), '---',
  ].join('\n');

  return (
    <Layout
      height="fill"
      header={(
        <PageHeader crumbs={[{ label: t('workspaceSkills'), to: '/skills' }]}
          title={item?.display_name || (importing ? t('ws.skills.import') : t('newSkill'))}
          extra={<ScopeLabel scopes={scopes} scope={scope} />}>
          {item && (
            <Button label={t(editable ? 'ws.duplicate' : 'ws.duplicateToCustomize')} variant={editable ? 'ghost' : 'secondary'} size="sm"
              icon={<Icon icon={Copy} />} onClick={duplicate} />
          )}
          {editable && item && (
            <MoreMenu label={t('ws.more')} alignment="end"
              items={[{ label: t('deleteSkill'), icon: Trash2, variant: 'destructive', onClick: () => setConfirming(true) }]} />
          )}
          {editable && (
            <Button label={t(importing ? 'importSkill' : 'save')} variant="primary" size="sm" isLoading={change.isPending}
              isDisabled={!ready || change.isPending} onClick={submit} />
          )}
        </PageHeader>
      )}
      content={(
        <LayoutContent padding={6}>
          <VStack gap={6} maxWidth={760}>
            {!editable && <Banner status="info" title={t('ws.readOnlyTitle')} description={t('ws.skills.readOnlyText')} />}
            {editable && change.isError && <Banner status="error" title={t(importing ? 'skillImportFailed' : 'updateFailed')} role="alert" />}

            <FormLayout>
              {!item && editable && (
                <FileInput label={t('ws.skills.zipField')} description={t('ws.skills.zipHint')} placeholder={t('ws.skills.zipPlaceholder')} accept=".zip,application/zip"
                  value={archive ?? null} onChange={(next) => setArchive(Array.isArray(next) ? next[0] : next ?? undefined)} />
              )}
              <TextInput label={t('displayName')} value={display} onChange={(next) => setDisplay(next.slice(0, 255))}
                isReadOnly={!editable} onEnter={submit} />
              {importing ? <Text color="secondary">{t('ws.skills.importText')}</Text> : (
                <>
                  <TextInput label={t('skillCommand')} startIcon={<Icon icon={Slash} />} value={name}
                    onChange={(next) => setName(next.slice(0, 64))} isReadOnly={!editable || Boolean(item)}
                    status={nameError ? { type: 'error', message: nameError } : undefined}
                    description={!item && editable ? t('ws.skills.commandHint') : undefined} onEnter={submit} />
                  {/\n/.test(description)
                    ? <TextArea label={t('description')} rows={2} value={description} onChange={(next) => setDescription(next.slice(0, 1024))} isReadOnly={!editable} />
                    : <TextInput label={t('description')} value={description} onChange={(next) => setDescription(next.slice(0, 1024))}
                      isReadOnly={!editable} onEnter={submit} />}
                </>
              )}
            </FormLayout>

            {!importing && (
              <Block title={t('instructions')}
                actions={(
                  <SegmentedControl label={t('ws.skills.viewLabel')} size="sm" value={view} onChange={(next) => setView(next as typeof view)}>
                    <SegmentedControlItem value="edit" label={t('ws.edit')} />
                    <SegmentedControlItem value="preview" label={t('ws.preview')} />
                  </SegmentedControl>
                )}>
                {view === 'edit' ? (
                  <VStack gap={3}>
                    <CodeBlock code={front} language="yaml" title="SKILL.md" hasLanguageLabel={false} hasCopyButton={false} size="sm" width="100%" />
                    <TextArea label={t('instructions')} isLabelHidden rows={rowsFor(instructions)} value={instructions} onChange={setInstructions}
                      isReadOnly={!editable} placeholder={editable ? t('ws.skills.instructionsPlaceholder') : undefined} />
                  </VStack>
                ) : (
                  instructions.trim()
                    ? <InstructionsPreview text={instructions} />
                    : <Text color="secondary">{t('ws.skills.nothingToPreview')}</Text>
                )}
                {(editable || allowed) && (
                  <Collapsible trigger={<Text weight="medium">{t('allowedSkillTools')}</Text>} chevronPosition="start" defaultIsOpen={Boolean(allowed)}>
                    <VStack paddingBlockStart={3}>
                      <TextInput label={t('allowedSkillTools')} isLabelHidden value={allowed} onChange={setAllowed} isReadOnly={!editable}
                        description={editable ? t('ws.skills.allowedHint') : undefined} />
                    </VStack>
                  </Collapsible>
                )}
              </Block>
            )}

            {item && <PackageBlock client={client} item={item} />}
            {item && <UsedByBlock client={client} item={item} identity={identity} />}

            <Block title={t('ws.sharing')} description={item ? t('ws.sharing.set', { scope: scopes.label(item) }) : undefined}>
              {!item && <ScopePicker identity={identity} scope={scope} change={setScope} description={t('ws.scopeLocked')} />}
              {item && item.visibility !== 'PERSONAL' && editable && (
                <Switch label={t('ws.hiddenFromMembers')} description={t('ws.hiddenFromMembersHint')} value={hidden} onChange={setHidden} />
              )}
            </Block>
          </VStack>
          {item && editable && (
            <DeleteDialog isOpen={confirming} onClose={() => setConfirming(false)} label={t('deleteSkill')} name={item.display_name}
              body={t('ws.delete.skill')}
              remove={async () => {
                await client.deleteSkill(item.id);
                void cache.invalidateQueries({ queryKey: key });
                void cache.invalidateQueries({ queryKey: ['workspace-usage'] });
                navigate('/skills', { replace: true });
              }} />
          )}
        </LayoutContent>
      )}
    />
  );
}

/**
 * The instructions as formatted text. Its headings start at level 3, under the page's "Instructions" heading, so a `#` in the
 * text can never become a second page heading. As in the chat, links open outside the app and images are not drawn.
 */
function InstructionsPreview({ text }: { text: string }) {
  const t = useText();
  const components = useMemo<Partial<MarkdownComponents>>(() => ({
    image: () => null,
    link: ({ href, children }) => {
      const url = externalUrl(href);
      if (!url) return <>{children}</>;
      return (
        <Link href={url} type="inherit" isExternalLink newTabLabel={t('ws.link.external')}
          onClick={(event) => {
            event.preventDefault();
            void openExternal(url).catch(() => toast({ tone: 'danger', title: t('openFailed') }));
          }}>
          {children}
        </Link>
      );
    },
  }), [t]);
  return <Markdown density="compact" autolink="gfm" headingLevelStart={3} components={components}>{text}</Markdown>;
}

const languages: Record<string, string> = {
  md: 'markdown', markdown: 'markdown', json: 'json', yaml: 'yaml', yml: 'yaml', py: 'python', js: 'js', ts: 'ts', html: 'html',
  css: 'css', sh: 'bash', xml: 'xml', sql: 'sql',
};

function PackageBlock({ client, item }: { client: Client; item: Skill }) {
  const t = useText();
  const id = item.id;
  const files = useQuery({ queryKey: [...key, id, 'files'], queryFn: () => client.skillFiles(id) });
  const [selected, setSelected] = useState<SkillFile>();
  const readable = Boolean(selected && selected.size <= 1_000_000
    && /\.(md|markdown|txt|json|yaml|yml|toml|csv|py|js|ts|html|css|sh|xml|sql)$/i.test(selected.path));
  const content = useQuery({
    queryKey: [...key, id, 'file', selected?.path],
    enabled: readable,
    queryFn: async ({ signal }) => (await storageRequest((await client.skillFile(id, selected!.path)).url, { signal })).text(),
  });
  const total = (files.data ?? []).reduce((sum, file) => sum + file.size, 0);
  const previewId = `${useId()}-preview`;

  return (
    <Block title={t('ws.package')} description={files.data
      ? t('ws.package.summary', { count: files.data.length, size: formatBytes(total) }) : undefined}>
      {files.isPending && (
        <VStack gap={2} role="status" aria-label={t('loading')} aria-busy="true">
          <Skeleton width="42%" height={12} />
          <Skeleton width="58%" height={12} index={1} />
        </VStack>
      )}
      {files.isError && <Text color="secondary" role="alert">{t('workspaceLoadFailed')}</Text>}
      {files.data?.length === 0 && <Text color="secondary">{t('ws.package.empty')}</Text>}
      {files.data && files.data.length > 0 && (
        <List header={<VisuallyHidden>{t('ws.package')}</VisuallyHidden>} hasDividers density="compact" edge="flush">
          {files.data.map((file) => (
            <ListItem
              key={file.path}
              itemKey={file.path}
              label={file.path}
              aria-label={file.path}
              aria-expanded={selected?.path === file.path}
              aria-controls={selected?.path === file.path ? previewId : undefined}
              startContent={<Icon icon={FileText} color="secondary" />}
              isSelected={selected?.path === file.path}
              onClick={() => setSelected(selected?.path === file.path ? undefined : file)}
              endContent={(
                <HStack gap={2} vAlign="center">
                  <Text type="supporting" hasTabularNumbers>{formatBytes(file.size)}</Text>
                  <IconButton label={t('downloadFile', { name: file.path })} icon={<Icon icon={Download} />} size="sm" variant="ghost"
                    onClick={() => {
                      void client.skillFile(id, file.path).then(({ url }) => openExternal(url))
                        .catch(() => toast({ tone: 'danger', title: t('downloadFailed') }));
                    }} />
                </HStack>
              )}
            />
          ))}
        </List>
      )}
      {selected && (
        <VStack id={previewId} gap={2}>
          {content.data != null && (
            <CodeBlock code={content.data} language={languages[selected.path.split('.').at(-1)?.toLowerCase() ?? ''] ?? 'plaintext'}
              title={selected.path} hasLanguageLabel={false} isWrapped maxHeight={360} size="sm" width="100%" />
          )}
          {!readable && <Text color="secondary">{t('noPreview')}</Text>}
          {readable && content.isPending && <Text color="secondary" role="status">{t('loading')}</Text>}
          {content.isError && <Text color="secondary" role="alert">{t('previewFailed')}</Text>}
        </VStack>
      )}
    </Block>
  );
}

function UsedByBlock({ client, item, identity }: { client: Client; item: Skill; identity: WorkspaceProps['identity'] }) {
  const t = useText();
  const scopes = useScopes(identity);
  const usage = useAgentUsage(client, 'skill', item.id);
  return (
    <Block title={t('ws.usedBy')} description={t('ws.skills.usedByText')}>
      {usage.pending && (
        <VStack role="status" aria-label={t('loading')} aria-busy="true"><Skeleton width="46%" height={12} /></VStack>
      )}
      {!usage.pending && usage.failed && <Text color="secondary" role="alert">{t('ws.usedByFailed')}</Text>}
      {!usage.pending && !usage.failed && usage.agents?.length === 0 && <Text color="secondary">{t('ws.usedByNone')}</Text>}
      {usage.agents && usage.agents.length > 0 && (
        <List header={<VisuallyHidden>{t('ws.usedBy')}</VisuallyHidden>} hasDividers density="compact" edge="flush">
          {usage.agents.map((agent) => (
            <ListItem key={agent.id} label={agent.name} endContent={<ScopeLabel scopes={scopes} scope={agent} />} />
          ))}
        </List>
      )}
    </Block>
  );
}
