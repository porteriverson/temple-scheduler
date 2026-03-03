# Temple Appointment Watcher (Chrome Extension MV3)

Local-only Chrome extension scaffold for polling temple appointment availability.

## Features

- Manifest V3 extension with service worker background script.
- Polling with `fetch(..., { credentials: 'include' })` to reuse your logged-in browser session.
- Exponential backoff on `429`, `5xx`, and network failures.
- Diffing logic tracks changes between polls.
- Notification duplicate suppression with TTL persisted in `chrome.storage.local`.
- React popup with:
  - Temple availability list
  - Manual refresh button
  - Dev logging toggle
  - "Open booking page" link per temple

## Project structure

- `manifest.json`
- `src/background/service-worker.js`
- `src/background/poller.js`
- `src/popup/index.html`
- `src/popup/popup.jsx`
- `src/popup/popup.css`
- `src/icons/icon.png`
- `package.json`

## Install and build

1. Install dependencies:

```bash
npm install
```

2. Build extension output:

```bash
npm run build
```

This creates a loadable extension in `dist/`.

## Load extension in Chrome

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Click **Load unpacked**.
4. Select the `dist/` folder.

## Use with your logged-in session

1. Log in to `https://www.churchofjesuschrist.org` in the same Chrome profile.
2. Open the extension popup and click **Refresh now**.
3. Open extension service worker logs:
   - `chrome://extensions` -> your extension -> **Service Worker** -> **Inspect**.

## Capture the real availability API request

1. Open `https://www.churchofjesuschrist.org` and navigate to the temple scheduling flow.
2. Open DevTools -> **Network**.
3. Filter to **Fetch/XHR**.
4. Trigger an availability search on the website.
5. Find the availability request and right click -> **Copy** -> **Copy as cURL**.
6. Use that request to update `src/background/poller.js`.

Update these placeholders in `poller.js`:

- `/** TODO: replace POLL_URL with the real endpoint captured from DevTools **/`
- `/** TODO: if endpoint needs CSRF, fetch token from cookie named 'XSRF-TOKEN' or from page meta tag **/`

Also map your real query param names and body structure in:

- `buildRequestUrl(settings)`
- `buildRequestHeaders()`
- `normalizeResponse(raw, settings)`

## Runtime message API

- `GET_STATE`
  - Request: `{ type: 'GET_STATE' }`
  - Response: `{ ok: true, data: PopupState }`
- `REFRESH_NOW`
  - Request: `{ type: 'REFRESH_NOW' }`
  - Response: `{ ok: true, data: PopupState }` or `{ ok: false, error }`
- `UPDATE_SETTINGS`
  - Request: `{ type: 'UPDATE_SETTINGS', payload: Partial<Settings> }`
  - Response: `{ ok: true, data: Settings }`

## Storage schema (`chrome.storage.local`)

- `settings`
  - `devMode: boolean` (default `true`)
  - `templeIds: string[]`
  - `temples: Array<{ id, name, location, bookingUrl }>`
  - `startDate?: string`, `endDate?: string`
- `latestResults`
  - `fetchedAtISO: string | null`
  - `temples: TempleResult[]`
- `runtimeState`
  - `lastPollAtISO?: string | null`
  - `lastSuccessAtISO?: string | null`
  - `nextAllowedPollAtMs: number`
  - `consecutiveErrors: number`
  - `nextDelayMs: number`
  - `lastError?: string`
- `notifiedIndex`
  - map: `openingKey -> expiresAtEpochMs`

## Security and privacy notes

- This project is designed to keep all data local in your browser extension storage.
- No credentials/tokens/cookies are sent to third-party servers by this scaffold.
- Do not paste cookies, auth headers, or tokens into public repositories.
- Review and follow the target website Terms of Service before automating requests.
- Use **Refresh now** only when you want to check availability to reduce rate-limit risk.

## Dev tips

- Leave **Dev logging** enabled in popup while wiring the endpoint.
- Keep service worker console open to inspect request/response logs.
- Test parsing by first adapting `normalizeResponse` against known sample response JSON.
- Then validate live polling in the extension.
