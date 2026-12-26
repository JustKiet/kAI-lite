import { Calendar, CircleAlert, Database, FileText, Github, Gitlab, Globe, Mail, Plug, Slack, Ticket, type LucideIcon } from 'lucide-react';
import type { Model } from '../platform/client';
import type { AgentConnector, Connector } from '../platform/workspace';

/** The model catalog as the service sends it. The shared `Model` type declares only part of it. */
export interface ModelInfo extends Model {
  provider?: string | null;
  context_window?: number | null;
  supports_vision?: boolean;
  supports_tool_use?: boolean;
  default_temperature?: number | null;
  status?: string | null;
}

/** A connector as the service sends it. The shared `Connector` type declares only part of it. */
export interface ConnectorInfo extends Connector {
  secret_hint?: string | null;
  last_checked_at?: string | null;
  tools_fetched_at?: string | null;
  created_at?: string | null;
  owner_user_id?: string | null;
}

export type Attached = AgentConnector & { connector: ConnectorInfo };

/** Used by the Admin screens too. */
export const modelName = (model: Pick<Model, 'id' | 'display_name'>) => model.display_name || model.id;

/** "128K", "1M": the boards write token counts compactly. */
export function formatTokens(value: number) {
  const trim = (number: number) => String(Number(number.toFixed(1)));
  if (value >= 1_000_000) return `${trim(value / 1_000_000)}M`;
  if (value >= 1_000) return `${trim(value / 1_000)}K`;
  return String(value);
}

const icons: [RegExp, LucideIcon][] = [
  [/calendar/, Calendar], [/doc/, FileText], [/web|search/, Globe], [/jira/, Ticket], [/github/, Github],
  [/gitlab/, Gitlab], [/slack/, Slack], [/sentry/, CircleAlert], [/mail/, Mail], [/sql|database|postgres/, Database],
];

/** Used by the Admin screens too. */
export function connectorIcon(connector: Pick<Connector, 'slug' | 'name'>): LucideIcon {
  const text = `${connector.slug} ${connector.name}`.toLowerCase();
  return icons.find(([pattern]) => pattern.test(text))?.[1] ?? Plug;
}

/** True when the person still has to connect their own account. */
export const needsAccount = (connector: Pick<Connector, 'auth_status'>) =>
  connector.auth_status === 'needs_auth' || connector.auth_status === 'expired' || connector.auth_status === 'error';
