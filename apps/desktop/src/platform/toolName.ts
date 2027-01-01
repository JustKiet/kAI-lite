/**
 * How a tool's name is shown: UPPER_SNAKE_CASE, whatever style its server uses. Display only. Grants, calls and
 * lookups keep the server's own name.
 */
export function displayToolName(name: string): string {
  return name
    .replace(/([a-z])([A-Z])/g, '$1_$2')
    .replace(/([A-Z0-9])([A-Z][a-z])/g, '$1_$2')
    .replace(/[^\p{L}\p{N}]+/gu, '_')
    .replace(/^_+|_+$/g, '')
    .toUpperCase() || name;
}

/** Whether a tool, as displayed, matches what was typed in a filter. Spaces stand for underscores. */
export function matchesToolName(name: string, filter: string): boolean {
  return displayToolName(name).includes(filter.trim().replace(/[\s_-]+/g, '_').toUpperCase());
}
