import { describe, expect, it } from 'vitest';
import {
  chunkPath, clip, failureOf, isProcessing, isReady, libraryContext, mentionText, readsAsMarkdown, stageOf, titleOf,
  type LibraryView,
} from './records';

describe('document stages', () => {
  it('folds the eight job states into what a person sees', () => {
    expect(stageOf('PENDING')).toBe('waiting');
    expect(stageOf('QUEUED')).toBe('queued');
    expect(['EXTRACTING', 'CHUNKING', 'EMBEDDING'].map(stageOf)).toEqual(['indexing', 'indexing', 'indexing']);
    expect(stageOf('SUMMARIZING')).toBe('summarizing');
    expect(stageOf('COMPLETED')).toBe('ready');
    expect(stageOf('FAILED')).toBe('failed');
  });

  it('treats a document with no job on record as ready', () => {
    expect(stageOf(null)).toBe('ready');
    expect(stageOf(undefined)).toBe('ready');
    expect(isReady({ status: null })).toBe(true);
    expect(isReady({ status: 'FAILED' })).toBe(false);
  });

  it('polls only while the service is working', () => {
    expect(isProcessing('QUEUED')).toBe(true);
    expect(isProcessing('SUMMARIZING')).toBe(true);
    expect(isProcessing('PENDING')).toBe(false);
    expect(isProcessing('COMPLETED')).toBe(false);
    expect(isProcessing('FAILED')).toBe(false);
    expect(isProcessing(null)).toBe(false);
    expect(isProcessing('')).toBe(false);
  });
});

describe('chunk path', () => {
  it('joins the headings the splitter kept, in order', () => {
    expect(chunkPath({ metadata: { H2: '3.1 Overview', H1: '3 Findings' } })).toBe('3 Findings › 3.1 Overview');
    expect(chunkPath({ metadata: { H1: ' Method ', H3: '', H4: 'Sampling' } })).toBe('Method › Sampling');
  });

  it('is empty when there is nothing to show', () => {
    expect(chunkPath({ metadata: null })).toBe('');
    expect(chunkPath({})).toBe('');
    expect(chunkPath({ metadata: { H1: 4 } })).toBe('');
  });
});

describe('failure reasons', () => {
  it('maps the service messages to advice', () => {
    expect(failureOf('No text could be extracted: the PDF looks scanned, and OCR is off (OCR_ENGINE=none)')).toBe('scan');
    expect(failureOf('No text could be extracted (empty document?)')).toBe('noText');
    expect(failureOf('The document produced no text to index')).toBe('noText');
    expect(failureOf('Unsupported file type: .xyz')).toBe('unsupported');
    expect(failureOf('File exceeds the upload limit')).toBe('limit');
    expect(failureOf('Could not queue the document for processing')).toBe('queue');
    expect(failureOf('Extraction took longer than 300s')).toBe('timeout');
  });

  it('never passes an unknown message through', () => {
    expect(failureOf('psycopg.OperationalError: connection refused at 10.0.0.4')).toBe('generic');
    expect(failureOf(null)).toBe('generic');
  });
});

describe('mentions and page format', () => {
  it('writes the mention the composer parses', () => {
    expect(mentionText('Supplier audit 2026')).toBe('@"Supplier audit 2026"');
    expect(mentionText('Supplier audit 2026', 4)).toBe('@"Supplier audit 2026":4');
    expect(mentionText('He said "hi"')).toBe('@"He said hi"');
  });

  it('reads PDF and text pages as plain text and the rest as Markdown', () => {
    expect(readsAsMarkdown({ document_type: 'pdf', original_filename: 'a.pdf' })).toBe(false);
    expect(readsAsMarkdown({ original_filename: 'notes.txt' })).toBe(false);
    expect(readsAsMarkdown({ document_type: 'xlsx', original_filename: 'a.xlsx' })).toBe(true);
    expect(readsAsMarkdown({ original_filename: 'deck.pptx' })).toBe(true);
  });
});

describe('titles and clipping', () => {
  it('shows a document without a title by its file name', () => {
    expect(titleOf({ title: 'Supplier audit', original_filename: 'audit.txt' })).toBe('Supplier audit');
    expect(titleOf({ title: '', original_filename: 'audit.txt' })).toBe('audit.txt');
  });

  it('clips by characters and never splits a surrogate pair', () => {
    expect(clip('abcdef', 3)).toBe('abc');
    expect(clip('short', 10)).toBe('short');
    expect(clip('a😀b', 2)).toBe('a😀');
  });

  it('knows which job states are still running', () => {
    expect(['QUEUED', 'EXTRACTING', 'CHUNKING', 'EMBEDDING', 'SUMMARIZING'].every(isProcessing)).toBe(true);
    expect(['PENDING', 'COMPLETED', 'FAILED', '', null, undefined].some(isProcessing)).toBe(false);
  });
});

describe('what the library tells the assistant', () => {
  const view = (patch: Partial<LibraryView> = {}): LibraryView => ({
    scope: { label: 'All documents' },
    counts: { documents: 128, ready: 121, processing: 4, failed: 3, pages: 4312 },
    search: '',
    matching: 128,
    sort: { by: 'updated', direction: 'descending' },
    rows: [
      { id: 'a', title: 'Q3 board pack', original_filename: 'q3.pptx', status: 'EMBEDDING', total_pages: null },
      { id: 'b', title: '', original_filename: 'risk_scores.csv', status: 'FAILED' },
      { id: 'c', title: 'Supplier audit 2026', original_filename: 'audit.pdf', status: 'COMPLETED', total_pages: 48 },
    ],
    ...patch,
  });

  it('names the screen, the place and the totals', () => {
    const context = libraryContext('Documents', view());
    expect(context.pathname).toBe('/documents');
    expect(context.type).toBe('documents');
    expect(context.title).toBe('Documents');
    expect(context.summary).toContain('Visible to: All documents.');
    expect(context.summary).toContain('128 documents there: 121 ready, 4 processing, 3 failed; 4312 pages in all.');
    expect(context.summary).not.toContain('Filtered by');
    expect(context.data).toMatchObject({
      scope: { label: 'All documents' },
      counts: { documents: 128, ready: 121, processing: 4, failed: 3, pages: 4312 },
      filters: {},
      matching: 128,
      sort: { by: 'updated', direction: 'descending' },
    });
  });

  it('lists the rows on screen with their stage, using the file name when there is no title', () => {
    expect(libraryContext('Documents', view()).data?.on_screen).toEqual([
      { document_id: 'a', title: 'Q3 board pack', status: 'indexing' },
      { document_id: 'b', title: 'risk_scores.csv', status: 'failed' },
      { document_id: 'c', title: 'Supplier audit 2026', status: 'ready', pages: 48 },
    ]);
  });

  it('says which filters are on and how many documents they leave', () => {
    const context = libraryContext('Documents', view({ search: '  audit ', only: 'failed', matching: 1, rows: [] }));
    expect(context.summary).toContain('Filtered by the search “audit” and only failed documents: 1 match.');
    expect(context.summary).not.toContain('on screen');
    expect(context.data).toMatchObject({ filters: { search: 'audit', status: 'failed' }, matching: 1, on_screen: [] });
  });

  it('does not invent totals while the list is loading', () => {
    const context = libraryContext('Documents', view({ counts: undefined, rows: [], matching: 0 }));
    expect(context.summary).toContain('The list is still loading.');
    expect(context.data).not.toHaveProperty('counts');
  });

  it('stays inside what the chat service accepts however much is on screen', () => {
    const long = 'x'.repeat(500);
    const rows = Array.from({ length: 30 }, (_, index) => ({
      id: `00000000-0000-0000-0000-${String(index).padStart(12, '0')}`, title: long, original_filename: 'f.pdf', status: 'COMPLETED', total_pages: 9,
    }));
    const context = libraryContext(long, view({ search: long, rows, scope: { label: long } }));
    expect(context.title.length).toBeLessThanOrEqual(200);
    expect(context.summary.length).toBeLessThanOrEqual(4000);
    expect((context.data!.on_screen as unknown[]).length).toBe(10);
    expect((context.data!.on_screen as { title: string }[]).every((row) => row.title.length === 120)).toBe(true);
    expect((context.data!.filters as { search: string }).search.length).toBe(100);
  });
});
