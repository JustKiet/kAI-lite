import { describe, expect, it } from 'vitest';
import type { AgentConnector, AgentRecord, Skill } from '../platform/workspace';
import { countChanges, draftFrom, planAttachments, toolsOf, type Draft } from './agent-draft';

const agent = {
  id: 'planner', name: 'Weekly planner', description: 'Plans the week', model_name: 'gpt-5.4-mini', system_prompt: 'Plan.',
  reasoning_effort: 'medium', temperature: 0.7, max_tokens: 4096, hidden_from_members: false,
} as unknown as AgentRecord;
const skill = (id: string) => ({ id, name: id, display_name: id, description: '', source_type: 'authored' }) as Skill;
const link = (id: string, tools: string[] | null) => ({ connector: { id, name: id }, enabled_tools: tools }) as unknown as AgentConnector;

describe('agent draft', () => {
  const base = draftFrom(agent, [skill('review'), skill('notes')], [link('calendar', ['list_events', 'get_event']), link('jira', null), link('docs', [])]);

  it('reads the saved agent, skills and tool access into one draft', () => {
    expect(base).toMatchObject({
      name: 'Weekly planner', prompt: 'Plan.', model: 'gpt-5.4-mini', effort: 'medium', temperature: 0.7, maxTokens: '4096', hidden: false,
      skills: ['review', 'notes'],
    });
    expect(base.connectors).toEqual([
      { id: 'calendar', mode: 'only', picked: ['list_events', 'get_event'] },
      { id: 'jira', mode: 'all', picked: [] },
      { id: 'docs', mode: 'none', picked: [] },
    ]);
  });

  it('keeps "all tools" (null) apart from "no tools" (empty list) when it saves', () => {
    expect(base.connectors.map(toolsOf)).toEqual([['list_events', 'get_event'], null, []]);
  });

  it('plans nothing and counts nothing for an untouched draft', () => {
    expect(planAttachments(base, base)).toEqual({ addSkills: [], removeSkills: [], setConnectors: [], removeConnectors: [] });
    expect(countChanges(base, base)).toBe(0);
  });

  it('plans only the attachment calls that changed', () => {
    const draft: Draft = {
      ...base,
      skills: ['notes', 'planning'],
      connectors: [
        { id: 'calendar', mode: 'only', picked: ['get_event', 'list_events'] },
        { id: 'jira', mode: 'only', picked: ['search_issues'] },
        { id: 'slack', mode: 'all', picked: [] },
      ],
    };
    expect(planAttachments(draft, base)).toEqual({
      addSkills: ['planning'],
      removeSkills: ['review'],
      setConnectors: [{ id: 'jira', mode: 'only', picked: ['search_issues'] }, { id: 'slack', mode: 'all', picked: [] }],
      removeConnectors: ['docs'],
    });
  });

  it('counts each changed field and attachment once', () => {
    const draft: Draft = { ...base, name: 'Planner', prompt: 'Plan better.', skills: ['review'], connectors: base.connectors.slice(0, 2) };
    expect(countChanges(draft, base)).toBe(4);
    expect(countChanges(draft, base, false)).toBe(2);
  });

  it('ignores surrounding spaces in the name and the token limit', () => {
    expect(countChanges({ ...base, name: ' Weekly planner ', maxTokens: ' 4096' }, base)).toBe(0);
    expect(countChanges({ ...base, maxTokens: '' }, base)).toBe(1);
  });

  it('starts a new agent from empty values', () => {
    expect(draftFrom(undefined)).toMatchObject({ name: '', model: '', effort: '', temperature: undefined, maxTokens: '', skills: [], connectors: [] });
  });
});
