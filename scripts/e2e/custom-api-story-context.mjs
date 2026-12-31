/**
 * Live Custom API + story-context e2e against the Kilo Code free gateway.
 *
 * Creates a Studio project through the dashboard UI, saves a "Story so far" note, uploads two
 * sample manga pages, and lets the real background → offscreen → CustomApiEngine pipeline translate
 * them through `https://api.kilo.ai/api/gateway` (no API key required; a placeholder bearer token is
 * sent because the saved Custom API shape requires a non-empty key). CDP captures the outbound
 * chat-completions requests from the offscreen document so the test can assert that the first page
 * receives the manual note and the second page receives the manual note plus the first page's
 * translated dialogue in `STORY_CONTEXT_JSON`.
 *
 * Usage:
 *   node scripts/e2e/custom-api-story-context.mjs
 *   KITES_KILO_MODEL=openrouter/free node scripts/e2e/custom-api-story-context.mjs
 *
 * Requires network access to api.kilo.ai and the cached OCR profile used by the other browser e2e
 * tests. Evidence (screenshots, captured requests, DB snapshot) is written to
 * `KITES_KILO_EVIDENCE_DIR` (default `/tmp/kites-kilo-story-context`).
 *
 * @e2e
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  attachExtensionConsole,
  closeBrowserPages,
  launchExtension,
  MODEL_PROFILE_DIR,
  releaseProfileLock,
  REPO_ROOT,
  resetKitesDatabase,
  runE2E,
  seedPopupState,
  wait,
  waitForServiceWorker,
} from './harness.mjs';

const KILO_BASE_URL = 'https://api.kilo.ai/api/gateway';
const KILO_MODEL = process.env.KITES_KILO_MODEL ?? 'kilo-auto/free';
const KILO_API_KEY = 'anonymous';
const STORY_NOTE =
  'The story follows a student named Ren and her teacher Captain Aoi.';
const PAGE_ONE = path.join(REPO_ROOT, 'src', 'test', 'test-img', 'image4.jpg');
const PAGE_TWO = path.join(REPO_ROOT, 'src', 'test', 'test-img', 'image6.jpg');
const EVIDENCE_DIR = process.env.KITES_KILO_EVIDENCE_DIR ?? '/tmp/kites-kilo-story-context';
const TRANSLATE_TIMEOUT_MS = 240_000;

/**
 * Fails loudly when an expected condition is false.
 *
 * @param condition - Condition that must hold.
 * @param message - Failure message.
 */
function assert(condition, message) {
  if (!condition) throw new Error(message);
}

/**
 * Clicks the first button whose text contains the given label.
 *
 * @param page - Puppeteer page.
 * @param label - Visible button text.
 */
async function clickButtonByText(page, label) {
  const clicked = await page.evaluate((text) => {
    const button = Array.from(document.querySelectorAll('button')).find((candidate) =>
      candidate.textContent?.includes(text)
    );
    if (!button) {
      return false;
    }
    button.click();
    return true;
  }, label);
  if (!clicked) throw new Error(`Button containing "${label}" was not found.`);
}

/**
 * Waits until a button with the given text exists.
 *
 * @param page - Puppeteer page.
 * @param label - Visible button text.
 * @param timeoutMs - Maximum wait.
 */
async function waitForButtonText(page, label, timeoutMs = 30_000) {
  await page.waitForFunction(
    (text) => Array.from(document.querySelectorAll('button')).some((button) => button.textContent?.includes(text)),
    { timeout: timeoutMs },
    label
  );
}

/**
 * Reads the Kites IndexedDB stores needed for assertions.
 *
 * @param page - Extension page with access to the Kites origin.
 * @returns Project folders, jobs, image metadata, and text blocks.
 */
async function readDbSnapshot(page) {
  return page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open('KitesDatabase');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction(['projectFolders', 'translationJobs', 'images', 'textBlocks'], 'readonly');
          const getAll = (store) =>
            new Promise((res, rej) => {
              const req = tx.objectStore(store).getAll();
              req.onsuccess = () => res(req.result);
              req.onerror = () => rej(req.error);
            });
          Promise.all([
            getAll('projectFolders'),
            getAll('translationJobs'),
            getAll('images'),
            getAll('textBlocks'),
          ])
            .then(([projectFolders, translationJobs, images, textBlocks]) => {
              db.close();
              resolve({
                projectFolders,
                translationJobs,
                images: images.map(({ rawImageBlob, translatedImageBlob, bakedImageBlob, ...rest }) => ({
                  ...rest,
                  hasRaw: Boolean(rawImageBlob),
                  hasTranslated: Boolean(translatedImageBlob),
                  hasBaked: Boolean(bakedImageBlob),
                })),
                textBlocks,
              });
            })
            .catch((error) => {
              db.close();
              reject(error);
            });
        };
      })
  );
}

/**
 * Polls IndexedDB until a matching job is completed with persisted text blocks.
 *
 * @param page - Extension page.
 * @param predicate - Job selector.
 * @param timeoutMs - Maximum wait.
 * @returns The completed job, its image metadata, and its text blocks.
 */
async function waitForCompletedJob(page, predicate, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let lastStatus = 'no matching job';
  while (Date.now() < deadline) {
    const snapshot = await readDbSnapshot(page);
    const job = snapshot.translationJobs.find(predicate);
    if (job) {
      lastStatus = `job ${job.id} status=${job.status}`;
      if (job.status === 'error') throw new Error(`Job ${job.id} failed.`);
      const image = snapshot.images.find((candidate) => candidate.jobId === job.id);
      const blocks = image ? snapshot.textBlocks.filter((block) => block.imageId === image.id) : [];
      if (job.status === 'completed' && blocks.length > 0) {
        return { snapshot, job, image, blocks };
      }
    }
    await wait(1_000);
  }
  throw new Error(`Timed out waiting for a completed job (${lastStatus}).`);
}

/**
 * Attaches CDP network capture to the offscreen document and records gateway requests.
 *
 * @param browser - Puppeteer browser.
 * @returns Live array of captured request records.
 */
function attachGatewayCapture(browser) {
  const requests = [];
  const attached = new WeakSet();
  const attachableTypes = new Set(['service_worker', 'background_page', 'page', 'other']);
  const decodeBase64 = (value) => Buffer.from(value, 'base64').toString('utf8');

  const attach = async (target) => {
    if (!attachableTypes.has(target.type()) || attached.has(target)) return;
    attached.add(target);
    try {
      const client = await target.createCDPSession();
      await client.send('Network.enable');
      client.on('Network.requestWillBeSent', async (event) => {
        if (!event.request.url.startsWith('https://api.kilo.ai/')) return;
        let postData = event.request.postData;
        if (!postData && event.request.hasPostData) {
          try {
            const result = await client.send('Network.getRequestPostData', { requestId: event.requestId });
            postData = result.postData;
          } catch (error) {
            console.warn('[kilo-e2e] Could not read request post data:', error);
          }
        }
        requests.push({
          requestId: event.requestId,
          url: event.request.url,
          method: event.request.method,
          postData,
          timestamp: Date.now(),
          streamedBody: '',
          bodySettled: false,
        });
        console.log(`[kilo-e2e] Captured gateway request: ${event.request.method} ${event.request.url}`);
      });
      client.on('Network.responseReceived', (event) => {
        const entry = requests.find((candidate) => candidate.requestId === event.requestId);
        if (!entry) return;
        entry.status = event.response.status;
        entry.responseHeaders = event.response.headers;
        // The engine cancels the body reader once it sees `[DONE]`, which can make CDP report a
        // canceled request with no response body. Streaming the resource at header time keeps
        // every SSE chunk so the assertion still sees the gateway's assistant content.
        void client.send('Network.streamResourceContent', { requestId: event.requestId })
          .then((result) => {
            if (typeof result.bufferedData === 'string' && result.bufferedData.length > 0) {
              entry.streamedBody = decodeBase64(result.bufferedData) + entry.streamedBody;
            }
          })
          .catch(() => {});
      });
      client.on('Network.dataReceived', (event) => {
        if (typeof event.data !== 'string' || event.data.length === 0) return;
        const entry = requests.find((candidate) => candidate.requestId === event.requestId);
        if (entry) entry.streamedBody += decodeBase64(event.data);
      });
      client.on('Network.loadingFinished', async (event) => {
        const entry = requests.find((candidate) => candidate.requestId === event.requestId);
        if (!entry) return;
        try {
          const body = await client.send('Network.getResponseBody', { requestId: event.requestId });
          entry.responseBody = body.base64Encoded
            ? decodeBase64(body.body)
            : body.body;
        } catch (error) {
          if (entry.streamedBody) {
            entry.responseBody = entry.streamedBody;
          } else {
            entry.responseBodyError = String(error);
            console.warn('[kilo-e2e] Could not read response body:', error);
          }
        }
        entry.bodySettled = true;
      });
      client.on('Network.loadingFailed', (event) => {
        const entry = requests.find((candidate) => candidate.requestId === event.requestId);
        if (!entry) return;
        if (entry.streamedBody) {
          entry.responseBody = entry.streamedBody;
        } else {
          entry.responseBodyError = `loading failed: ${event.errorText}`;
        }
        entry.bodySettled = true;
      });
    } catch (error) {
      console.warn('[kilo-e2e] Could not attach CDP to target:', error);
    }
  };

  browser.on('targetcreated', (target) => {
    void attach(target);
  });
  browser.on('targetchanged', (target) => {
    void attach(target);
  });
  for (const target of browser.targets()) {
    void attach(target);
  }
  return requests;
}

/**
 * Parses a captured chat-completions request body and extracts the story-context block.
 *
 * @param request - Captured request record.
 * @returns Parsed body, user prompt text, and story-context JSON when present.
 */
function parseGatewayRequest(request) {
  assert(request.postData, 'Captured gateway request has no POST body.');
  const body = JSON.parse(request.postData);
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const userMessage = messages.find((message) => message.role === 'user')?.content ?? '';
  const systemMessage = messages.find((message) => message.role === 'system')?.content ?? '';
  const match = userMessage.match(/STORY_CONTEXT_JSON:\n([\s\S]*?)\nEND_STORY_CONTEXT_JSON/);
  return {
    body,
    systemMessage,
    userMessage,
    storyContext: match ? JSON.parse(match[1]) : null,
  };
}

/**
 * Extracts the assistant content from a captured chat-completions response.
 *
 * Handles both the non-streaming JSON shape and the SSE `data:` deltas the engine now requests.
 *
 * @param request - Captured request record.
 * @returns Assistant content, or null when unavailable.
 */
function responseContent(request) {
  if (!request.responseBody) return null;
  try {
    const payload = JSON.parse(request.responseBody);
    return payload?.choices?.[0]?.message?.content ?? null;
  } catch {
    // Streaming responses arrive as SSE; accumulate delta content from the data lines.
  }
  let content = '';
  for (const line of request.responseBody.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    const data = line.slice(5).trim();
    if (!data || data === '[DONE]') continue;
    try {
      const chunk = JSON.parse(data);
      const delta = chunk?.choices?.[0]?.delta?.content;
      if (typeof delta === 'string') content += delta;
    } catch {
      // Ignore malformed or keep-alive lines; the assertions still require content.
    }
  }
  return content || null;
}

runE2E('custom-api-story-context', async () => {
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  releaseProfileLock(MODEL_PROFILE_DIR);
  const browser = await launchExtension({ userDataDir: MODEL_PROFILE_DIR });
  const logs = attachExtensionConsole(browser);
  const gatewayRequests = attachGatewayCapture(browser);

  try {
    await wait(5_000);
    const { target, extensionId } = await waitForServiceWorker(browser);
    const settingsPage = await browser.newPage();
    await settingsPage.goto(`chrome-extension://${extensionId}/popup.html`, { waitUntil: 'load' });
    await resetKitesDatabase(settingsPage);
    await settingsPage.close();
    const worker = await target.worker();

    const applied = await seedPopupState(worker, {
      storyContextFeatureEnabled: true,
      isExtensionEnabled: true,
      isAuto: false,
      manualMode: 'hover',
      concurrency: 1,
      sourceLang: 'auto',
      targetLang: 'en',
      activeEngineId: 'kilo-free',
      activeInpaintId: 'simple',
      activeOcrId: 'v6-small',
      bubbleMode: 'off',
      fallbackChain: [],
      webgpuMaster: true,
      customApis: [
        {
          id: 'kilo-free',
          provider: 'openai-compatible',
          modelName: KILO_MODEL,
          apiKey: KILO_API_KEY,
          baseUrl: KILO_BASE_URL,
          outputMode: 'prompt-only',
          storyContextEnabled: true,
          contextWindow: 8192,
          storyContextTokenBudget: 2048,
        },
      ],
    });
    assert(applied.activeEngineId === 'kilo-free', `activeEngineId did not stick: ${applied.activeEngineId}`);
    const savedApi = applied.customApis?.find((api) => api.id === 'kilo-free');
    assert(savedApi, 'Custom API config was dropped by popup-state normalization.');
    assert(savedApi.storyContextEnabled === true, 'storyContextEnabled did not stick.');
    assert(savedApi.modelName === KILO_MODEL, `modelName did not stick: ${savedApi.modelName}`);
    assert(savedApi.baseUrl === KILO_BASE_URL, `baseUrl did not stick: ${savedApi.baseUrl}`);
    console.log(`[kilo-e2e] Seeded Custom API ${savedApi.modelName} at ${savedApi.baseUrl} with story context enabled.`);

    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 1000 });
    page.on('pageerror', (error) => console.error('[kilo-e2e pageerror]', error));
    await page.goto(`chrome-extension://${extensionId}/index.html`, { waitUntil: 'load' });

    await waitForButtonText(page, 'View Projects');
    await clickButtonByText(page, 'View Projects');
    await waitForButtonText(page, 'Create Project');
    await clickButtonByText(page, 'Create Project');
    await page.waitForSelector('textarea[aria-label="Story so far"]', { timeout: 30_000 });

    await page.$eval(
      'textarea[aria-label="Story so far"]',
      (element, value) => {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
        setter.call(element, value);
        element.dispatchEvent(new Event('input', { bubbles: true }));
      },
      STORY_NOTE
    );
    await clickButtonByText(page, 'Save story context');
    const projectDeadline = Date.now() + 30_000;
    let project = null;
    while (Date.now() < projectDeadline) {
      const snapshot = await readDbSnapshot(page);
      project = snapshot.projectFolders.find((candidate) => candidate.storyContext === STORY_NOTE);
      if (project) break;
      await wait(500);
    }
    assert(project, 'Project story context note was not persisted.');
    console.log(`[kilo-e2e] Created project ${project.id} with story context note.`);

    await clickButtonByText(page, 'Open in Studio');
    await page.waitForSelector('input[type=file]', { timeout: 30_000 });

    const uploadPage = async (imagePath) => {
      const input = await page.$('input[type=file]');
      assert(input, 'Studio file input is missing.');
      await input.uploadFile(imagePath);
    };

    await uploadPage(PAGE_ONE);
    const pageOne = await waitForCompletedJob(
      page,
      (job) => job.folderId === project.id && job.projectOrder === 0,
      TRANSLATE_TIMEOUT_MS
    );
    console.log(`[kilo-e2e] Page 1 completed with ${pageOne.blocks.length} text blocks.`);
    await wait(2_000);
    await page.screenshot({ path: path.join(EVIDENCE_DIR, 'studio-page-1.png') });

    await uploadPage(PAGE_TWO);
    const pageTwo = await waitForCompletedJob(
      page,
      (job) => job.folderId === project.id && job.projectOrder === 1,
      TRANSLATE_TIMEOUT_MS
    );
    console.log(`[kilo-e2e] Page 2 completed with ${pageTwo.blocks.length} text blocks.`);
    await wait(2_000);
    await page.screenshot({ path: path.join(EVIDENCE_DIR, 'studio-page-2.png') });

    const deadline = Date.now() + 30_000;
    const responsesSettled = () =>
      gatewayRequests.length >= 2 &&
      gatewayRequests.every((request) => request.bodySettled || request.streamedBody.length > 0);
    while (!responsesSettled() && Date.now() < deadline) await wait(500);
    await wait(500);
    for (const request of gatewayRequests) {
      if (!request.responseBody && request.streamedBody) {
        request.responseBody = request.streamedBody;
      }
    }
    assert(gatewayRequests.length >= 2, `Expected at least 2 gateway requests, captured ${gatewayRequests.length}.`);
    for (const request of gatewayRequests) {
      assert(
        !request.responseBodyError,
        `Gateway response body capture failed: ${request.responseBodyError}`
      );
    }

    const parsedRequests = gatewayRequests.map((request) => ({
      ...request,
      parsed: parseGatewayRequest(request),
      content: responseContent(request),
    }));
    const first = parsedRequests[0];
    const second = parsedRequests[1];

    assert(first.url === `${KILO_BASE_URL}/chat/completions`, `Unexpected gateway URL: ${first.url}`);
    assert(first.parsed.body.model === KILO_MODEL, `Unexpected model: ${first.parsed.body.model}`);
    assert(first.parsed.storyContext, 'Page 1 request did not include STORY_CONTEXT_JSON.');
    assert(
      first.parsed.storyContext.manual_note === STORY_NOTE,
      `Page 1 story context note mismatch: ${JSON.stringify(first.parsed.storyContext)}`
    );
    assert(
      !first.parsed.storyContext.previous_pages,
      'Page 1 request unexpectedly included previous_pages.'
    );

    assert(second.parsed.storyContext, 'Page 2 request did not include STORY_CONTEXT_JSON.');
    assert(
      second.parsed.storyContext.manual_note === STORY_NOTE,
      `Page 2 story context note mismatch: ${JSON.stringify(second.parsed.storyContext)}`
    );
    assert(
      !('directive' in first.parsed.storyContext) && !('directive' in second.parsed.storyContext),
      'Story context must be narrative only and never include a directive.'
    );
    assert(
      Array.isArray(second.parsed.storyContext.previous_pages) && second.parsed.storyContext.previous_pages.length > 0,
      'Page 2 request did not include previous_pages in STORY_CONTEXT_JSON.'
    );
    const previousPage = second.parsed.storyContext.previous_pages[0];
    assert(previousPage.page === 1, `Expected previous page 1, got ${previousPage.page}.`);
    assert(
      Array.isArray(previousPage.lines) && previousPage.lines.length > 0,
      'Previous page lines were empty.'
    );
    assert(
      previousPage.lines.every((line) => typeof line === 'string' && line.trim().length > 0),
      'Previous page lines contained blanks.'
    );

    const pageOneTranslated = pageOne.blocks.map((block) => block.translatedText?.trim()).filter(Boolean);
    const pageTwoTranslated = pageTwo.blocks.map((block) => block.translatedText?.trim()).filter(Boolean);
    assert(pageOneTranslated.length > 0, 'Page 1 has no translated text blocks.');
    assert(pageTwoTranslated.length > 0, 'Page 2 has no translated text blocks.');
    assert(
      pageOneTranslated.some((line) => /[A-Za-z]/.test(line)),
      'Page 1 translations do not contain Latin text.'
    );
    assert(
      pageTwoTranslated.some((line) => /[A-Za-z]/.test(line)),
      'Page 2 translations do not contain Latin text.'
    );
    assert(
      pageOne.blocks.some((block) => block.translatedText !== block.originalText),
      'Page 1 translations are identical to the source text.'
    );
    assert(
      pageTwo.blocks.some((block) => block.translatedText !== block.originalText),
      'Page 2 translations are identical to the source text.'
    );
    assert(first.content, 'Page 1 gateway response had no assistant content.');
    assert(second.content, 'Page 2 gateway response had no assistant content.');

    const evidence = {
      model: KILO_MODEL,
      baseUrl: KILO_BASE_URL,
      storyNote: STORY_NOTE,
      projectId: project.id,
      pageOne: {
        jobId: pageOne.job.id,
        status: pageOne.job.status,
        blocks: pageOne.blocks.map((block) => ({
          originalText: block.originalText,
          translatedText: block.translatedText,
        })),
        request: {
          url: first.url,
          status: first.status,
          model: first.parsed.body.model,
          storyContext: first.parsed.storyContext,
          responseContent: first.content,
        },
      },
      pageTwo: {
        jobId: pageTwo.job.id,
        status: pageTwo.job.status,
        blocks: pageTwo.blocks.map((block) => ({
          originalText: block.originalText,
          translatedText: block.translatedText,
        })),
        request: {
          url: second.url,
          status: second.status,
          model: second.parsed.body.model,
          storyContext: second.parsed.storyContext,
          responseContent: second.content,
        },
      },
      capturedRequestCount: parsedRequests.length,
    };
    fs.writeFileSync(path.join(EVIDENCE_DIR, 'evidence.json'), `${JSON.stringify(evidence, null, 2)}\n`);
    fs.writeFileSync(
      path.join(EVIDENCE_DIR, 'requests.json'),
      `${JSON.stringify(
        parsedRequests.map((request) => ({
          url: request.url,
          method: request.method,
          status: request.status,
          model: request.parsed.body.model,
          storyContext: request.parsed.storyContext,
          responseContent: request.content,
          responseBody: request.responseBody,
        })),
        null,
        2
      )}\n`
    );
    fs.writeFileSync(
      path.join(EVIDENCE_DIR, 'console.log'),
      `${logs.filter((line) => /CustomApiEngine|BaseLlmTranslationEngine|PipelineOrchestrator|TranslationManager|Story|story|kilo|Kilo|error|Error|failed|Failed/.test(line)).join('\n')}\n`
    );
    console.log(`[kilo-e2e] Evidence written to ${EVIDENCE_DIR}`);
    console.log(`[kilo-e2e] Page 1 story context: ${JSON.stringify(first.parsed.storyContext)}`);
    console.log(`[kilo-e2e] Page 2 story context: ${JSON.stringify(second.parsed.storyContext)}`);
  } finally {
    await wait(1_000);
    await closeBrowserPages(browser);
  }
});
