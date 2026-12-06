/**
 * Local fixture pages that reproduce the two reader layouts the extension regression tests cover.
 *
 * The real sites (a paginated manga reader and a lazy-loading webtoon reader) sit behind bot
 * challenges and change their markup without notice, which made the old "site" tests fail for
 * reasons that had nothing to do with Kites. These fixtures keep the DOM traps — `#image-container`,
 * `img.comic-image`, a long inline-SVG placeholder with the real URL in `data-src` — and serve the
 * artwork from localhost, so the tests are deterministic and offline.
 *
 * @e2e
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { REPO_ROOT } from '../harness.mjs';

/** Page artwork with real text lines for OCR. */
const PAGE_IMAGE = path.join(REPO_ROOT, 'src', 'test', 'test-img', 'image6.jpg');

/**
 * A long inline-SVG placeholder, matching the "> 300 chars" lazy-placeholder heuristic in
 * `src/content/mediaTargets.ts`. The real page URL lives only in `data-src`.
 */
const PLACEHOLDER = `data:image/svg+xml;base64,${Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="1200">${'<!-- spacer for the lazy-placeholder heuristic -->'.repeat(8)}<rect width="100%" height="100%" fill="#111827"/></svg>`
).toString('base64')}`;

/** HTML for the paginated reader: one visible page inside `#image-container`. */
const PAGINATED_PAGE = `<!DOCTYPE html>
<html><head><title>Paginated reader fixture</title>
<style>body{margin:0;background:#0b0b0b}#image-container img{display:block;width:800px}</style>
</head><body>
<div id="image-container"><img src="/image.jpg?page=1" width="800" height="1200" alt="page 1"></div>
</body></html>`;

/**
 * HTML for the lazy reader: every page ships an inline-SVG placeholder in `src` and the real URL in
 * `data-src`. The real site swaps them when a page scrolls into view; the regression was that Kites
 * queued the placeholder, so this fixture leaves the placeholder in place and proves the resolver
 * reads `data-src` without waiting for the swap.
 */
const LAZY_PAGE = `<!DOCTYPE html>
<html><head><title>Lazy reader fixture</title>
<style>body{margin:0;background:#0b0b0b}img.comic-image{display:block;width:800px;margin-bottom:40px}</style>
</head><body>
<img class="comic-image" src="${PLACEHOLDER}" data-src="__ORIGIN__/image.jpg?page=1" width="800" height="1200" alt="page 1">
<img class="comic-image" src="${PLACEHOLDER}" data-src="__ORIGIN__/image.jpg?page=2" width="800" height="1200" alt="page 2">
<script>
  // The real reader swaps the placeholder for the page URL once the page scrolls into view.
  // Kites does not attach a hover control to a page that is still showing the placeholder, so the
  // fixture has to reproduce the swap; the regression assertion is that the queued URL is the
  // resolved http page, never the data: placeholder.
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const image = entry.target;
      observer.unobserve(image);
      setTimeout(() => {
        const real = image.getAttribute('data-src');
        if (real) image.src = real;
      }, 600);
    }
  }, { threshold: 0.1 });
  document.querySelectorAll('img.comic-image').forEach((image) => observer.observe(image));
</script>
</body></html>`;

/**
 * Start the fixture server.
 *
 * @returns The listening server, its origin, and the two fixture paths.
 */
export async function startReaderServer() {
  const imageBytes = fs.readFileSync(PAGE_IMAGE);
  const server = http.createServer((request, response) => {
    const url = request.url ?? '/';
    if (url.startsWith('/image.jpg')) {
      response.writeHead(200, { 'Content-Type': 'image/jpeg' });
      response.end(imageBytes);
      return;
    }
    if (url.startsWith('/reader/lazy')) {
      // Absolute data-src URLs, matching the CDN URLs the real reader uses; the resolver needs
      // an absolute URL to register the target the hover control later looks up.
      const origin = `http://${request.headers.host}`;
      response.writeHead(200, { 'Content-Type': 'text/html' });
      response.end(LAZY_PAGE.replaceAll('__ORIGIN__', origin));
      return;
    }
    if (url.startsWith('/reader/paginated')) {
      response.writeHead(200, { 'Content-Type': 'text/html' });
      response.end(PAGINATED_PAGE);
      return;
    }
    response.writeHead(404, { 'Content-Type': 'text/plain' });
    response.end('not found');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const origin = `http://127.0.0.1:${port}`;
  return {
    server,
    origin,
    paginatedUrl: `${origin}/reader/paginated/`,
    lazyUrl: `${origin}/reader/lazy/`,
  };
}
