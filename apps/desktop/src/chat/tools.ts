import type { IntlShape } from 'react-intl';
import type { TraceStep } from '../platform/client';
import { displayToolName } from '../platform/toolName';

type Kind = 'documents' | 'web' | 'calendar' | 'read' | 'write' | 'shell';

function kindOf(name: string): Kind | undefined {
  const tool = name.toLowerCase();
  if (tool.includes('retrieve_relevant_documents') || tool.includes('search_documents') || tool.includes('document')) return 'documents';
  if (/web_?search|search_web|exa_/.test(tool)) return 'web';
  if (tool.includes('calendar')) return 'calendar';
  if (/^(read_file|ls|glob|grep)$/.test(tool)) return 'read';
  if (/^(write_file|edit_file)$/.test(tool)) return 'write';
  if (tool === 'execute' || tool.includes('python') || tool.includes('sandbox')) return 'shell';
}

// Agent Management generates this connector prefix for Composio apps. It means nothing to a reader.
const COMPOSIO_PREFIX = /^cp-[a-z0-9-]+_/;

/** "retrieve_relevant_documents" reads as a sentence: Searching documents, or Searched documents once it is done. */
export function toolLabel(intl: IntlShape, step: Pick<TraceStep, 'toolName' | 'status'>, done = step.status === 'resolved') {
  const composio = COMPOSIO_PREFIX.test(step.toolName);
  const kind = composio ? undefined : kindOf(step.toolName);
  if (kind) return intl.formatMessage({ id: `chat.tool.${kind}.${done ? 'done' : 'run'}` });
  const tool = displayToolName(step.toolName.replace(COMPOSIO_PREFIX, ''));
  return intl.formatMessage({ id: done ? 'chat.tool.done' : 'chat.tool.run' }, { tool });
}

/** "Searched documents, read files, searched the web". */
export function toolSummary(intl: IntlShape, steps: TraceStep[]) {
  const labels = [...new Set(steps.map((step) => toolLabel(intl, step, true)))];
  return labels.map((label, index) => index === 0 ? label : label.charAt(0).toLocaleLowerCase(intl.locale) + label.slice(1)).join(', ');
}
