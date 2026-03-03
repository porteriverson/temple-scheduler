import {
  DEFAULT_RESULTS,
  DEFAULT_RUNTIME_STATE,
  DEFAULT_SETTINGS,
  pollOnce
} from './poller.js';

async function getStore() {
  const data = await chrome.storage.local.get([
    'settings',
    'latestResults',
    'runtimeState'
  ]);

  return {
    settings: {
      ...DEFAULT_SETTINGS,
      ...(data.settings || {})
    },
    latestResults: data.latestResults || DEFAULT_RESULTS,
    runtimeState: {
      ...DEFAULT_RUNTIME_STATE,
      ...(data.runtimeState || {})
    }
  };
}

function makeLogger(settings) {
  return (...args) => {
    if (!settings.devMode) {
      return;
    }
    console.log('[TempleWatcher]', ...args);
  };
}

async function seedDefaults() {
  const existing = await chrome.storage.local.get([
    'settings',
    'latestResults',
    'runtimeState'
  ]);

  const payload = {};
  if (!existing.settings) {
    payload.settings = DEFAULT_SETTINGS;
  }
  if (!existing.latestResults) {
    payload.latestResults = DEFAULT_RESULTS;
  }
  if (!existing.runtimeState) {
    payload.runtimeState = DEFAULT_RUNTIME_STATE;
  }

  if (Object.keys(payload).length > 0) {
    await chrome.storage.local.set(payload);
  }

}

function buildPopupState(store) {
  return {
    settings: store.settings,
    latestResults: store.latestResults,
    runtimeState: store.runtimeState
  };
}

async function runPollCycle(reason = 'manual-refresh') {
  const store = await getStore();
  const logger = makeLogger(store.settings);

  logger('Starting poll cycle', { reason, settings: store.settings });

  const result = await pollOnce({
    settings: store.settings,
    previousResults: store.latestResults,
    runtimeState: store.runtimeState,
    logger
  });

  await chrome.storage.local.set({
    latestResults: result.latestResults,
    runtimeState: result.runtimeState
  });

  return result;
}

chrome.runtime.onInstalled.addListener(async () => {
  await seedDefaults();
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  (async () => {
    if (message?.type === 'GET_STATE') {
      const store = await getStore();
      sendResponse({ ok: true, data: buildPopupState(store) });
      return;
    }

    if (message?.type === 'REFRESH_NOW') {
      const result = await runPollCycle('manual-refresh');
      const store = await getStore();
      sendResponse({
        ok: result.ok,
        data: buildPopupState(store),
        ...(result.ok ? {} : { error: result.error || 'Polling failed' })
      });
      return;
    }

    if (message?.type === 'UPDATE_SETTINGS') {
      const store = await getStore();
      const nextSettings = {
        ...store.settings,
        ...(message.payload || {})
      };

      await chrome.storage.local.set({ settings: nextSettings });

      sendResponse({ ok: true, data: nextSettings });
      return;
    }

    sendResponse({ ok: false, error: 'Unknown message type' });
  })().catch((error) => {
    sendResponse({ ok: false, error: error?.message || 'Unexpected error' });
  });

  return true;
});
