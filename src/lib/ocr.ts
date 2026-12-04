'use client';

/**
 * Free, on-device text extraction. Files never leave the browser for OCR:
 * - PDFs with a text layer: read directly with pdf.js
 * - scanned PDFs and photos: Tesseract.js (German + English) running in a Web Worker
 * Tesseract downloads its engine and language data once from its CDN; no document content is sent.
 */
export interface OcrResult { text: string; engine: 'pdf-text' | 'tesseract'; pages: number }

type Progress = (stage: string, pct: number) => void;

async function loadPdf(file: Blob) {
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';
  return pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
}

async function tesseract(images: (Blob | HTMLCanvasElement)[], onProgress?: Progress): Promise<string> {
  const { createWorker } = await import('tesseract.js');
  const worker = await createWorker(['deu', 'eng'], 1, {
    logger: (m: { status: string; progress: number }) => onProgress?.(m.status === 'recognizing text' ? 'Reading text' : 'Loading OCR engine', m.progress),
  });
  try {
    const parts: string[] = [];
    for (const img of images) {
      const { data } = await worker.recognize(img);
      parts.push(data.text);
    }
    return parts.join('\n\n');
  } finally {
    await worker.terminate();
  }
}

/** Downscale very large phone photos before OCR — faster and usually more accurate. */
async function prepareImage(file: Blob): Promise<Blob | HTMLCanvasElement> {
  if (typeof createImageBitmap === 'undefined') return file;
  try {
    const bmp = await createImageBitmap(file);
    const max = 2400;
    const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
    if (scale === 1) return file;
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * scale);
    c.height = Math.round(bmp.height * scale);
    c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
    return c;
  } catch {
    return file;
  }
}

export async function extractText(file: File | Blob, onProgress?: Progress): Promise<OcrResult> {
  const type = file.type || ('name' in file ? guessType((file as File).name) : '');
  if (type === 'application/pdf') {
    onProgress?.('Reading PDF', 0.05);
    const pdf = await loadPdf(file);
    const pages = Math.min(pdf.numPages, 15);
    const parts: string[] = [];
    for (let i = 1; i <= pages; i++) {
      const page = await pdf.getPage(i);
      const tc = await page.getTextContent();
      let line = '';
      let lastY: number | null = null;
      const lines: string[] = [];
      for (const it of tc.items as { str: string; transform: number[]; hasEOL?: boolean }[]) {
        const y = it.transform[5];
        if (lastY != null && Math.abs(y - lastY) > 2) { lines.push(line.trim()); line = ''; }
        line += (line && !line.endsWith(' ') ? ' ' : '') + it.str;
        lastY = y;
        if (it.hasEOL) { lines.push(line.trim()); line = ''; lastY = null; }
      }
      if (line) lines.push(line.trim());
      parts.push(lines.filter(Boolean).join('\n'));
      onProgress?.('Reading PDF', i / pages);
    }
    const text = parts.join('\n\n').trim();
    if (text.replace(/\s/g, '').length > 40) return { text, engine: 'pdf-text', pages };
    // scanned PDF → render pages and OCR them
    const canvases: HTMLCanvasElement[] = [];
    for (let i = 1; i <= Math.min(pdf.numPages, 3); i++) {
      const page = await pdf.getPage(i);
      const viewport = page.getViewport({ scale: 2 });
      const c = document.createElement('canvas');
      c.width = viewport.width;
      c.height = viewport.height;
      await page.render({ canvas: c, canvasContext: c.getContext('2d')!, viewport }).promise;
      canvases.push(c);
    }
    return { text: (await tesseract(canvases, onProgress)).trim(), engine: 'tesseract', pages: canvases.length };
  }
  if (type.startsWith('image/')) {
    const img = await prepareImage(file);
    return { text: (await tesseract([img], onProgress)).trim(), engine: 'tesseract', pages: 1 };
  }
  if (type.startsWith('text/')) return { text: await file.text(), engine: 'pdf-text', pages: 1 };
  throw new Error('Text can only be extracted from PDFs, images and text files.');
}

export function guessType(name: string): string {
  const ext = name.split('.').pop()?.toLowerCase();
  return ext === 'pdf' ? 'application/pdf' : ext === 'png' ? 'image/png' : ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'webp' ? 'image/webp' : ext === 'heic' ? 'image/heic' : ext === 'txt' ? 'text/plain' : '';
}

export function canOcr(type: string): boolean {
  return type === 'application/pdf' || (type.startsWith('image/') && type !== 'image/heic') || type.startsWith('text/');
}
