import type { IntlShape } from 'react-intl';

/** The extension as a short upper-case tag: PDF, XLSX, CSV; the MIME subtype when there is none. */
export function kindLabel(name: string, mime?: string | null) {
  const extension = name.includes('.') ? name.split('.').at(-1)! : '';
  const label = extension || mime?.split('/').at(-1)?.split(/[+;]/)[0] || 'FILE';
  return label.slice(0, 5).toLocaleUpperCase();
}

/** 182 KB, 2.4 MB: decimal units, one decimal at most. */
export function formatSize(intl: IntlShape, bytes: number) {
  const number = (value: number) => intl.formatNumber(value, { maximumFractionDigits: value >= 100 ? 0 : 1 });
  if (bytes < 1000) return `${number(bytes)} B`;
  if (bytes < 1_000_000) return `${number(bytes / 1000)} KB`;
  if (bytes < 1_000_000_000) return `${number(bytes / 1_000_000)} MB`;
  return `${number(bytes / 1_000_000_000)} GB`;
}

export function hostOf(url: string) {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

const typeNames: Record<string, string> = {
  pdf: 'PDF', docx: 'Word', doc: 'Word', xlsx: 'Excel', xls: 'Excel', pptx: 'PowerPoint', csv: 'CSV', tsv: 'TSV',
  png: 'Image', jpg: 'Image', jpeg: 'Image', gif: 'Image', webp: 'Image', avif: 'Image', svg: 'SVG',
  md: 'Markdown', txt: 'Text', log: 'Text', json: 'JSON', html: 'HTML', htm: 'HTML', xml: 'XML',
  py: 'Python', js: 'JavaScript', jsx: 'JavaScript', ts: 'TypeScript', tsx: 'TypeScript', yaml: 'YAML', yml: 'YAML',
  sql: 'SQL', sh: 'Shell', css: 'CSS', zip: 'ZIP',
};

/** "PDF", "Excel", "Python": what to call a file in words, from its extension and then its MIME type. */
export function typeName(name: string, mime?: string | null) {
  const extension = name.includes('.') ? name.split('.').at(-1)!.toLowerCase() : '';
  if (typeNames[extension]) return typeNames[extension];
  if (mime?.startsWith('image/')) return 'Image';
  if (mime?.startsWith('text/')) return 'Text';
  return kindLabel(name, mime);
}
