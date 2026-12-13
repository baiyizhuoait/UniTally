import { parseTngPages, type Cell } from './tngBill';
import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
GlobalWorkerOptions.workerSrc = workerUrl;
export async function parseTngPdf(data: ArrayBuffer, password?: string) {
  const job = getDocument({ data, password, isEvalSupported: false, verbosity: 0 });
  try {
    const doc = await job.promise;
    const pages: Cell[][] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const viewport = page.getViewport({ scale: 1 });
      const cells: Cell[] = [];
      for (const item of (await page.getTextContent()).items) {
        if (!('str' in item) || !item.str.trim()) continue;
        const [x, y] = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
        cells.push([x, y, item.str.trim()]);
      }
      pages.push(cells);
      page.cleanup();
    }
    return parseTngPages(pages);
  } finally {
    await job.destroy();
  }
}
