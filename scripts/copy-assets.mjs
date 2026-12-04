// Copies the pdf.js worker into /public so PDFs are parsed locally without a CDN.
import { copyFileSync, mkdirSync } from 'node:fs';
mkdirSync('public', { recursive: true });
copyFileSync('node_modules/pdfjs-dist/build/pdf.worker.min.mjs', 'public/pdf.worker.min.mjs');
console.log('copied pdf.worker.min.mjs');
