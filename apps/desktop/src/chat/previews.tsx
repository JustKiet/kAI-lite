import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { CodeBlock } from '@astryxdesign/core/CodeBlock';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { StackItem, VStack } from '@astryxdesign/core/Stack';
import { Table, type TableColumn } from '@astryxdesign/core/Table';
import { Text } from '@astryxdesign/core/Text';
import { Toolbar } from '@astryxdesign/core/Toolbar';
import { ChevronLeft, ChevronRight, Minus, Plus } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import { useIntl } from 'react-intl';
import { Markdown } from './Markdown';
import { withPagePolicy } from './pagePolicy';
import type { PreviewKind } from './Sources';

const textLimit = 320_000;
const rowLimit = 500;

type Meta = (value: string | undefined) => void;

export function PreviewBody({ bytes, kind, mime, name, text, onMeta }: {
  bytes: Uint8Array<ArrayBuffer>;
  kind: PreviewKind;
  mime: string;
  name: string;
  /** The decoded text of a text file, when the panel has already read it. */
  text?: string;
  onMeta?: Meta;
}) {
  switch (kind) {
    case 'pdf': return <PdfPreview bytes={bytes} onMeta={onMeta} />;
    case 'docx':
    case 'xlsx': return <OfficePreview bytes={bytes} kind={kind} onMeta={onMeta} />;
    case 'image': return <ImagePreview bytes={bytes} mime={mime} />;
    case 'text': return <TextPreview name={name} mime={mime} text={text ?? new TextDecoder().decode(bytes.subarray(0, textLimit))} truncated={bytes.length > textLimit} onMeta={onMeta} />;
  }
}

function useMeta(onMeta: Meta | undefined, value: string | undefined) {
  useEffect(() => {
    onMeta?.(value);
    return () => onMeta?.(undefined);
  }, [onMeta, value]);
}

function Note({ children, role }: { children: string; role?: 'status' }) {
  return <Text type="supporting" color="secondary" role={role}>{children}</Text>;
}

function Truncated() {
  const intl = useIntl();
  return <Note>{intl.formatMessage({ id: 'previewTruncated' })}</Note>;
}

/** The preview could not be made: one banner, with a retry when the caller can offer one. */
function Failed({ retry }: { retry?: () => void }) {
  const intl = useIntl();
  return (
    <Banner status="error" title={intl.formatMessage({ id: 'previewFailed' })} collapsible={false}
      endContent={retry ? <Button variant="secondary" size="sm" label={intl.formatMessage({ id: 'retry' })} onClick={retry} /> : undefined} />
  );
}

/** Splits delimited text into rows, honouring quotes; keeps the first `limit` and counts the rest. */
function parseDelimited(text: string, delimiter: string, limit: number) {
  const rows: string[][] = [];
  let total = 0;
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const endRow = () => {
    row.push(cell);
    cell = '';
    if (row.length > 1 || row[0] !== '') {
      total += 1;
      if (rows.length < limit) rows.push(row);
    }
    row = [];
  };
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') { cell += '"'; index += 1; }
      else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"' && cell === '') quoted = true;
    else if (char === delimiter) { row.push(cell); cell = ''; }
    else if (char === '\n') endRow();
    else if (char !== '\r') cell += char;
  }
  if (cell !== '' || row.length) endRow();
  return { rows, total };
}

const numeric = /^[+\-−]?\d[\d,.]*%?$/;

/** The names CodeBlock knows a language by, for the extensions a file can come with. */
const codeLanguages: Record<string, string> = {
  py: 'python', js: 'js', jsx: 'jsx', ts: 'ts', tsx: 'tsx', mjs: 'js', cjs: 'js', sh: 'bash', bash: 'bash', zsh: 'zsh', sql: 'sql',
  json: 'json', yaml: 'yaml', yml: 'yaml', css: 'css', html: 'html', htm: 'html', xml: 'xml', svg: 'svg',
};

function TextPreview({ name, mime, text, truncated, onMeta }: { name: string; mime: string; text: string; truncated: boolean; onMeta?: Meta }) {
  const extension = name.split('.').at(-1)?.toLowerCase() ?? '';
  if (extension === 'html' || extension === 'htm' || mime === 'text/html') return <HtmlPreview text={text} truncated={truncated} onMeta={onMeta} />;
  if (extension === 'json' || mime === 'application/json') return <JsonPreview text={text} truncated={truncated} onMeta={onMeta} />;
  if (extension === 'md') return <MarkdownPreview text={text} truncated={truncated} onMeta={onMeta} />;
  if (extension === 'csv' || extension === 'tsv') return <TablePreview text={text} delimiter={extension === 'tsv' ? '\t' : ','} truncated={truncated} onMeta={onMeta} />;
  if (extension === 'log') return <LogPreview text={text} truncated={truncated} onMeta={onMeta} />;
  return <CodePreview text={text} language={codeLanguages[extension]} truncated={truncated} onMeta={onMeta} />;
}

function useLineCount(onMeta: Meta | undefined, text: string) {
  const intl = useIntl();
  const count = useMemo(() => text.replace(/\n$/, '').split('\n').length, [text]);
  useMeta(onMeta, useMemo(() => intl.formatMessage({ id: 'chat.preview.lines' }, { count }), [intl, count]));
}

function MarkdownPreview({ text, truncated, onMeta }: { text: string; truncated: boolean; onMeta?: Meta }) {
  useMeta(onMeta, undefined);
  return (
    <VStack gap={3}>
      <Card variant="muted" padding={4}><Markdown text={text} compact headingLevelStart={2} /></Card>
      {truncated && <Truncated />}
    </VStack>
  );
}

/** Plain text and source code: the lines, numbered, in the file's language when it has one Astryx can colour. */
function CodePreview({ text, language, truncated, onMeta }: { text: string; language?: string; truncated: boolean; onMeta?: Meta }) {
  const intl = useIntl();
  useLineCount(onMeta, text);
  return (
    <VStack gap={3}>
      <CodeBlock code={text.replace(/\n$/, '')} language={language ?? 'plaintext'} hasLineNumbers={language != null} isWrapped={language == null}
        hasLanguageLabel={false} hasCopyButton={false} width="100%" aria-label={intl.formatMessage({ id: 'chat.preview.code' })} />
      {truncated && <Truncated />}
    </VStack>
  );
}

const logLine = /^(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d+)?Z?|\d{2}:\d{2}:\d{2}(?:[.,]\d+)?)\s+(?:(ERROR|FATAL|WARN|WARNING|INFO|DEBUG|TRACE)\b\s*)?(.*)$/;

/** A log keeps its rows in order, and the warnings and errors are highlighted; the level word is in the line, so colour is never alone. */
function LogPreview({ text, truncated, onMeta }: { text: string; truncated: boolean; onMeta?: Meta }) {
  const intl = useIntl();
  const code = useMemo(() => text.replace(/\n$/, ''), [text]);
  const marked = useMemo(() => code.split('\n').flatMap((line, index) => {
    const level = logLine.exec(line)?.[2];
    return level === 'ERROR' || level === 'FATAL' || level === 'WARN' || level === 'WARNING' ? [index + 1] : [];
  }), [code]);
  useLineCount(onMeta, text);
  return (
    <VStack gap={3}>
      <CodeBlock code={code} language="plaintext" hasLineNumbers highlightLines={marked} hasLanguageLabel={false} hasCopyButton={false} width="100%"
        aria-label={intl.formatMessage({ id: 'chat.preview.code' })} />
      {truncated && <Truncated />}
    </VStack>
  );
}

type Row = Record<string, unknown>;

/** An HTML file: the page as a browser would draw it, in a sandbox with scripts off, or its source. */
function HtmlPreview({ text, truncated, onMeta }: { text: string; truncated: boolean; onMeta?: Meta }) {
  const intl = useIntl();
  const t = (id: string) => intl.formatMessage({ id });
  const [view, setView] = useState('page');
  const page = useMemo(() => withPagePolicy(text), [text]);
  return (
    <VStack gap={3}>
      <SegmentedControl label={t('chat.preview.view')} value={view} onChange={setView} size="sm">
        <SegmentedControlItem value="page" label={t('chat.preview.page')} />
        <SegmentedControlItem value="source" label={t('chat.preview.source')} />
      </SegmentedControl>
      {view === 'page' ? (
        <>
          {/* Astryx has no frame component. An empty sandbox turns scripts, forms, pop-ups and navigation off, and the page
              gets an origin of its own, so it cannot reach the app. It is drawn on a light canvas, as the file expects. */}
          <iframe title={t('chat.preview.pageFrame')} sandbox="" srcDoc={page} referrerPolicy="no-referrer"
            style={{ display: 'block', width: '100%', height: '70vh', border: 'var(--border-width) solid var(--color-border)', borderRadius: 'var(--radius-element)', colorScheme: 'light', background: 'Canvas' }} />
          <Note>{t('chat.preview.pageNote')}</Note>
          {truncated && <Truncated />}
        </>
      ) : <CodePreview text={text} language="html" truncated={truncated} onMeta={onMeta} />}
    </VStack>
  );
}

/** A cell's text: plain values as they are, anything nested as compact JSON. */
function cellText(value: unknown) {
  if (value == null) return '';
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

/** JSON: a list of records is a table (a column per key, in order of first use), anything else formatted code. */
function JsonPreview({ text, truncated, onMeta }: { text: string; truncated: boolean; onMeta?: Meta }) {
  const parsed = useMemo(() => {
    // A file cut short is not valid JSON; it is shown as it came.
    if (truncated) return undefined;
    try { return { value: JSON.parse(text) as unknown }; } catch { return undefined; }
  }, [text, truncated]);
  const value = parsed?.value;
  if (Array.isArray(value) && value.length > 0 && value.every((item) => item != null && typeof item === 'object' && !Array.isArray(item))) {
    return <JsonTable records={value as Row[]} onMeta={onMeta} />;
  }
  return <CodePreview text={parsed ? JSON.stringify(value, null, 2) : text} language="json" truncated={truncated} onMeta={onMeta} />;
}

function JsonTable({ records, onMeta }: { records: Row[]; onMeta?: Meta }) {
  const intl = useIntl();
  const shown = records.slice(0, rowLimit);
  const keys = useMemo(() => {
    const found: string[] = [];
    for (const record of records.slice(0, rowLimit)) for (const key of Object.keys(record)) if (!found.includes(key)) found.push(key);
    return found;
  }, [records]);
  const columns = useMemo(() => keys.map((key, index): TableColumn<Row> => ({
    key: `c${index}`,
    header: key,
    align: records.slice(0, rowLimit).every((record) => record[key] == null || typeof record[key] === 'number') ? 'end' : 'start',
  })), [keys, records]);
  const data = useMemo(() => records.slice(0, rowLimit).map((record): Row =>
    Object.fromEntries(keys.map((key, index) => [`c${index}`, cellText(record[key])]))), [records, keys]);
  useMeta(onMeta, useMemo(() => intl.formatMessage({ id: 'chat.preview.items' }, { count: records.length }), [intl, records.length]));
  return (
    <VStack gap={3}>
      <Table columns={columns} data={data} density="compact" aria-label={intl.formatMessage({ id: 'filePreview' })} />
      {records.length > shown.length && (
        <Note>{intl.formatMessage({ id: 'chat.preview.firstItems' }, { shown: intl.formatNumber(rowLimit), total: intl.formatNumber(records.length) })}</Note>
      )}
    </VStack>
  );
}

function TablePreview({ text, delimiter, truncated, onMeta }: { text: string; delimiter: string; truncated: boolean; onMeta?: Meta }) {
  const intl = useIntl();
  const { rows, total } = useMemo(() => parseDelimited(text, delimiter, rowLimit + 1), [text, delimiter]);
  const [head = [], ...body] = rows;
  const columnCount = Math.max(head.length, ...body.map((row) => row.length));
  const records = Math.max(0, total - 1);
  const columns = useMemo(() => Array.from({ length: columnCount }, (_, column): TableColumn<Row> => {
    const values = body.map((row) => row[column]).filter(Boolean);
    return {
      key: `c${column}`,
      header: head[column] ?? '',
      align: values.length > 0 && values.every((value) => numeric.test(value)) ? 'end' : 'start',
    };
  }), [body, columnCount, head]);
  const data = useMemo(() => body.slice(0, rowLimit).map((row): Row => Object.fromEntries(Array.from({ length: columnCount }, (_, column) => [`c${column}`, row[column] ?? '']))), [body, columnCount]);
  useMeta(onMeta, useMemo(() => intl.formatMessage({ id: 'chat.preview.rows' }, { count: records }), [intl, records]));
  return (
    <VStack gap={3}>
      <Table columns={columns} data={data} density="compact" aria-label={intl.formatMessage({ id: 'filePreview' })} />
      {records > rowLimit && (
        <Note>{intl.formatMessage({ id: 'chat.preview.firstRows' }, { shown: intl.formatNumber(rowLimit), total: intl.formatNumber(records) })}</Note>
      )}
      {truncated && <Truncated />}
    </VStack>
  );
}

function ImagePreview({ bytes, mime }: { bytes: Uint8Array<ArrayBuffer>; mime: string }) {
  const intl = useIntl();
  const [url, setUrl] = useState<string>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
    const imageMime = /^image\/(png|jpeg|gif|webp|avif)$/.test(mime) ? mime : '';
    const objectUrl = URL.createObjectURL(new Blob([bytes], { type: imageMime }));
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [bytes, mime]);
  if (failed) return <Failed />;
  // Astryx has no component for showing a picture at its own size, so this is a plain <img>; the address is a local object URL.
  return url && (
    <img alt={intl.formatMessage({ id: 'filePreview' })} src={url} onError={() => setFailed(true)}
      style={{ display: 'block', maxWidth: '100%', height: 'auto', margin: 'auto', borderRadius: 'var(--radius-element)' }} />
  );
}

const zooms = [0.5, 0.75, 1, 1.25, 1.5, 2];

function PdfPreview({ bytes, onMeta }: { bytes: Uint8Array<ArrayBuffer>; onMeta?: Meta }) {
  const intl = useIntl();
  const t = (id: string, values?: Record<string, string | number>) => intl.formatMessage({ id }, values);
  const [pdf, setPdf] = useState<PDFDocumentProxy>();
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState(2);
  const [failed, setFailed] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  useMeta(onMeta, useMemo(() => pdf ? t('chat.preview.pages', { count: pdf.numPages }) : undefined, [pdf]));
  useEffect(() => {
    let disposed = false;
    let destroy: (() => Promise<void>) | undefined;
    setFailed(false);
    setPdf(undefined);
    setPage(1);
    void Promise.all([import('pdfjs-dist/legacy/build/pdf.mjs'), import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')])
      .then(async ([pdfjs, worker]) => {
        if (disposed) return;
        pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
        const task = pdfjs.getDocument({
          data: bytes.slice(), useWasm: false, enableXfa: false,
          disableFontFace: true, isOffscreenCanvasSupported: false,
        });
        destroy = () => task.destroy();
        const doc = await task.promise;
        if (!disposed) setPdf(doc);
      })
      .catch(() => { if (!disposed) setFailed(true); });
    return () => {
      disposed = true;
      void destroy?.().catch(() => undefined);
    };
  }, [bytes]);
  useEffect(() => {
    const element = canvas.current;
    if (!pdf || !element) return;
    let disposed = false;
    let render: RenderTask | undefined;
    void pdf.getPage(page).then(async (content) => {
      if (disposed) return;
      const original = content.getViewport({ scale: 1 });
      const scale = Math.min(1.5, 900 / Math.max(original.width, original.height));
      const viewport = content.getViewport({ scale });
      element.width = Math.ceil(viewport.width);
      element.height = Math.ceil(viewport.height);
      render = content.render({ canvas: element, viewport });
      await render.promise;
    }).catch(() => { if (!disposed) setFailed(true); });
    return () => { disposed = true; render?.cancel(); };
  }, [page, pdf]);
  if (failed) return <Failed />;
  const percent = Math.round(zooms[zoom] * 100);
  return (
    <VStack gap={3}>
      {!pdf && <Note role="status">{t('loading')}</Note>}
      {pdf && (
        <Toolbar label={t('filePreview')} size="sm" dividers={['bottom']} centerContent={(
          <>
            <IconButton variant="ghost" icon={<Icon icon={ChevronLeft} size="sm" />} label={t('previousPage')} isDisabled={page <= 1} onClick={() => setPage(page - 1)} />
            <Text type="supporting" hasTabularNumbers>{t('pageCount', { page, total: pdf.numPages })}</Text>
            <IconButton variant="ghost" icon={<Icon icon={ChevronRight} size="sm" />} label={t('nextPage')} isDisabled={page >= pdf.numPages} onClick={() => setPage(page + 1)} />
            <IconButton variant="ghost" icon={<Icon icon={Minus} size="sm" />} label={t('chat.preview.zoomOut')} isDisabled={zoom <= 0} onClick={() => setZoom(zoom - 1)} />
            <Text type="supporting" hasTabularNumbers>{t('chat.preview.zoom', { percent })}</Text>
            <IconButton variant="ghost" icon={<Icon icon={Plus} size="sm" />} label={t('chat.preview.zoomIn')} isDisabled={zoom >= zooms.length - 1} onClick={() => setZoom(zoom + 1)} />
          </>
        )} />
      )}
      <StackItem isScrollable>
        {/* The page is drawn by pdf.js onto a canvas: there is no Astryx component for that. */}
        <canvas key={page} ref={canvas} hidden={!pdf} role="img" aria-label={t('filePreview')}
          style={{ display: 'block', margin: 'auto', maxWidth: 'none', width: `${percent}%`, borderRadius: 'var(--radius-element)' }} />
      </StackItem>
    </VStack>
  );
}

type OfficeResult = { text: string; truncated: boolean } | { rows: string[][]; truncated: boolean } | { failed: true };

const letters = (index: number) => {
  let value = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) value = String.fromCharCode(65 + ((n - 1) % 26)) + value;
  return value;
};

function OfficePreview({ bytes, kind, onMeta }: { bytes: Uint8Array<ArrayBuffer>; kind: 'docx' | 'xlsx'; onMeta?: Meta }) {
  const intl = useIntl();
  const [result, setResult] = useState<OfficeResult>();
  useMeta(onMeta, useMemo(() => kind === 'docx' ? intl.formatMessage({ id: 'chat.preview.converted' }) : undefined, [intl, kind]));
  useEffect(() => {
    setResult(undefined);
    const worker = new Worker(new URL('./office.worker.ts', import.meta.url), { type: 'module' });
    let active = true;
    const finish = (value: OfficeResult) => {
      clearTimeout(timer);
      worker.terminate();
      if (active) setResult(value);
    };
    const timer = setTimeout(() => finish({ failed: true }), 10_000);
    worker.onmessage = ({ data }: MessageEvent<OfficeResult>) => finish(data);
    worker.onerror = () => finish({ failed: true });
    const copy = bytes.slice();
    worker.postMessage({ bytes: copy.buffer, kind }, [copy.buffer]);
    return () => {
      active = false;
      clearTimeout(timer);
      worker.terminate();
    };
  }, [bytes, kind]);
  if (!result) return <Note role="status">{intl.formatMessage({ id: 'loading' })}</Note>;
  if ('failed' in result) return <Failed />;
  if ('text' in result) {
    return (
      <VStack gap={3}>
        <CodeBlock code={result.text} language="plaintext" isWrapped hasLanguageLabel={false} hasCopyButton={false} width="100%" />
        {result.truncated && <Truncated />}
      </VStack>
    );
  }
  return <SheetPreview rows={result.rows} truncated={result.truncated} />;
}

/** A spreadsheet as it looks in one: column letters across the top, row numbers down the side. */
function SheetPreview({ rows, truncated }: { rows: string[][]; truncated: boolean }) {
  const intl = useIntl();
  const columnCount = Math.max(0, ...rows.map((row) => row.length));
  const columns = useMemo(() => [
    { key: 'row', header: '', align: 'end' as const },
    ...Array.from({ length: columnCount }, (_, column): TableColumn<Row> => {
      const values = rows.slice(1).map((row) => row[column]).filter(Boolean);
      return { key: `c${column}`, header: letters(column), align: values.length > 0 && values.every((value) => numeric.test(value)) ? 'end' : 'start' };
    }),
  ] as TableColumn<Row>[], [columnCount, rows]);
  const data = useMemo(() => rows.map((row, rowIndex): Row => ({
    row: rowIndex + 1,
    ...Object.fromEntries(Array.from({ length: columnCount }, (_, column) => [`c${column}`, row[column] ?? ''])),
  })), [columnCount, rows]);
  return (
    <VStack gap={3}>
      <Table columns={columns} data={data} density="compact" dividers="grid" aria-label={intl.formatMessage({ id: 'filePreview' })} />
      {truncated && <Truncated />}
    </VStack>
  );
}
