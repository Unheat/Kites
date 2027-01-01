# Privacy Policy for Kites: Spatial Manga Translator

**Last Updated:** September 11, 2026

Kites ("we", "our", or "the extension") is an open-source browser extension designed to translate comic and manga images directly inside your web browser. We believe in complete transparency and user privacy.

This Privacy Policy explains how Kites handles your data when you use the extension.

---

## 1. Local-First Processing (Your Images Never Leave Your Device)

- **On-Device OCR & Inpainting:** Optical character recognition (PaddleOCR) and AI background inpainting (LaMa Manga, AOT-GAN) run entirely on your local machine using WebGPU and WebAssembly.
- **No Image Uploads:** Raw image files, comic panels, and reading materials are processed in-memory and stored locally in your browser's IndexedDB storage. They are never uploaded to our servers or any third-party image hosting services.
- **Automatic Storage Pruning:** Locally cached translation jobs and image blobs in IndexedDB are automatically deleted after 7 days.

---

## 2. Information We Handle

### A. Website Content (Text for Translation)
When you trigger a translation:
- Only the **extracted text strings** (dialogue, narration) from the comic speech bubbles are sent to your configured translation provider:
  - **Local WebGPU (WebLLM):** 100% on-device. No text is sent across the internet.
  - **Google Translate (Default):** Text is sent directly to Google Translate endpoints to retrieve translated strings.
  - **Kites Cloud Shared Pool:** Text is sent to our Cloudflare Worker backend to route through community AI inference models.
  - **Custom APIs (BYOK):** Text is sent directly to your configured provider (OpenAI, Anthropic, Google Gemini) using your private API key.
- **Story context (optional, Custom APIs only):** If you explicitly enable "Send story context" on a saved Custom API, that API also receives your "Story so far" note, your per-project tone/style directive, translated dialogue lines from earlier pages of the same Studio project, and the glossary (when enabled). Story context is **off by default**, is never sent to WebLLM, Google Translate, or the Kites Cloud Shared Pool, and never includes source text or images. You can turn it off per API at any time in the API settings.

### B. Authentication Information (Optional)
- Signing in is **completely optional**. You can use Kites with Google Translate, WebLLM, and Custom APIs without any account.
- If you choose to use the free **Kites Cloud Shared Pool**, we use `chrome.identity` (Google OAuth) to verify your account.
- We only receive your public user identifier (`sub`), email address, and name to prevent abuse and manage daily rate-limiting quotas. We never access your Google password, contacts, Google Drive, or any other personal Google account data.

---

## 3. Data Storage & Security

- **Settings & API Keys:** Your preferred languages, engine selections, and private API keys are saved strictly in `chrome.storage.local` on your device.
- **Story context:** Studio "Story so far" notes, per-project tone/style directives, and context span settings are stored locally in IndexedDB with the project. Previous-page dialogue is derived from locally stored translated text blocks in IndexedDB. Live chapter story-context sessions (when available) are kept only in `chrome.storage.session`, which is in-memory and cleared on browser restart or extension reload. Story context is never uploaded to Kites servers or included in logs.
- **No Data Selling or Sharing:** We do not sell, rent, monetize, or share your personal data, reading habits, or translated text with any third-party advertisers or data brokers.
- **No Telemetry or Tracking:** Kites contains zero analytics SDKs, tracking pixels, or diagnostic beacons.

---

## 4. Permissions Used

- **`activeTab` & `<all_urls>`:** Required to discover comic `<img>` elements on web pages you browse and overlay translated speech bubbles in-place.
- **`contextMenus`:** Enables right-click "Translate Image" and "Crop & Translate Area" functionality; story-context selection capture (adding selected text to the "Story so far" note) uses the same permission when available.
- **`offscreen`:** Runs neural network models (WebGPU / WASM) in an isolated offscreen document without timing out service workers.
- **`storage`:** Stores your local preferences and API keys, plus in-memory session storage for live chapter story context.
- **`identity`:** Used solely for optional Google OAuth authentication to the community translation pool.
- **`declarativeNetRequestWithHostAccess`:** Temporarily sets the `Referer` header with session-scoped `modifyHeaders` rules scoped to the image's own domain, so anti-hotlinking image CDNs serve images you are translating.
- **`unlimitedStorage`:** Keeps locally stored models and caches (WebLLM model weights and OCR assets in Cache Storage, plus translation jobs and Studio projects in IndexedDB) beyond the default extension storage quota.
- **`sidePanel`:** Opens Kites' own interface (Home, Batch, Settings and the Custom API form) in Chrome's side panel via the "Open in sidebar" button so it stays open while browsing; the button is hidden where the API is unavailable.

---

## 5. Open Source Transparency

Kites is licensed under the **GNU General Public License v3.0 (GPLv3)**. Our entire source code, including all build scripts and network requests, is publicly auditable on GitHub:
https://github.com/Unheat/Kites

---

## 6. Contact & Inquiries

If you have questions, concerns, or bug reports regarding this Privacy Policy or Kites:
- **GitHub Issues:** https://github.com/Unheat/Kites/issues
- **Repository:** https://github.com/Unheat/Kites
