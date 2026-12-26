self.onmessage = async ({ data }: MessageEvent<{ bytes: ArrayBuffer; kind: 'docx' | 'xlsx' }>) => {
  try {
    if (data.kind === 'docx') {
      const { default: mammoth } = await import('mammoth');
      const { value } = await mammoth.extractRawText({ arrayBuffer: data.bytes });
      self.postMessage({ text: value.slice(0, 320_000), truncated: value.length > 320_000 });
    } else {
      const { readSheet } = await import('read-excel-file/browser');
      const rows = await readSheet(data.bytes);
      const truncated = rows.length > 80 || rows.some((row) => row.length > 16);
      self.postMessage({
        rows: rows.slice(0, 80).map((row) => row.slice(0, 16).map((cell) =>
          cell instanceof Date ? cell.toISOString().slice(0, 10) : String(cell ?? '').slice(0, 2_000),
        )),
        truncated,
      });
    }
  } catch {
    self.postMessage({ failed: true });
  }
};
