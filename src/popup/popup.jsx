import React, { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';

const NEXT_OPENINGS_COUNT = 3;
const DEFAULT_BOOKING_URL = 'https://www.churchofjesuschrist.org/temples/schedule/appointment?lang=eng';
const APPOINTMENT_TYPE_OPTIONS = [
  { value: 'PROXY_BAPTISM', label: 'Proxy Baptism' },
  { value: 'PROXY_INITIATORY', label: 'Proxy Initiatory' },
  { value: 'PROXY_ENDOWMENT', label: 'Proxy Endowment' },
  { value: 'PROXY_SEALING', label: 'Proxy Sealing' }
];

/** TODO: verify this endpoint and payload shape from DevTools if it changes */
const TEMPLE_MESSAGES_ENDPOINT = 'https://tos.churchofjesuschrist.org/api/languages';
const TEMPLE_SEARCH_FALLBACK_ENDPOINT = 'https://tos.churchofjesuschrist.org/api/temples/search';
const LANGUAGE_MESSAGES_PAYLOAD = {
  locale: {
    languageCode: 'ENGLISH',
    nativeLang: 'English',
    englishName: 'English',
    id: 0,
    isoCode: 'en',
    isoCodes: ['en', 'eng', 'Latn', 'US', 'GB'],
    writingSystem: {
      isoCode: 'Latn',
      nameOrder: 'GIVEN_NAME_SURNAME_SUFFIX'
    }
  },
  gedcomxLanguages: [
    { languageTag: 'en', languageName: null },
    { languageTag: 'de', languageName: null },
    { languageTag: 'x-Latn', languageName: null }
  ]
};

let templeDictionaryCache = null;

function sendMessage(message) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(message, (response) => {
      const chromeError = chrome.runtime.lastError;
      if (chromeError) {
        resolve({ ok: false, error: chromeError.message });
        return;
      }
      resolve(response || { ok: false, error: 'No response from service worker' });
    });
  });
}

function formatDate(iso) {
  if (!iso) {
    return 'Unknown';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  const dayPart = date.toLocaleDateString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric'
  });
  const timePart = date.toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit'
  });
  return `${dayPart} • ${timePart}`;
}

function formatAppointmentTypeLabel(typeValue) {
  const match = APPOINTMENT_TYPE_OPTIONS.find((option) => option.value === typeValue);
  return match?.label || 'Unknown type';
}

function sanitizeTemples(rows) {
  const result = [];
  for (const row of rows) {
    const orgId = Number(row.orgId);
    if (!Number.isFinite(orgId) || orgId <= 0) {
      continue;
    }

    const templeId = String(row.id || orgId);
    result.push({
      id: templeId,
      orgId,
      name: (row.name || `Temple ${orgId}`).trim(),
      location: (row.location || '').trim(),
      bookingUrl: (row.bookingUrl || '').trim() || DEFAULT_BOOKING_URL
    });
  }
  return result;
}

function buildTempleLocation(temple) {
  if (temple?.location) {
    return temple.location;
  }

  const city = temple?.city || temple?.addressCity || '';
  const state = temple?.state || temple?.addressState || '';
  const country = temple?.country || temple?.addressCountry || '';
  return [city, state, country].filter(Boolean).join(', ');
}

function normalizeTempleResult(item) {
  const orgId = Number(
    item?.templeOrgId
    ?? item?.templeOrgID
    ?? item?.templeOrgid
    ?? item?.unitNumber
    ?? item?.id
    ?? 0
  );
  if (!Number.isFinite(orgId) || orgId <= 0) {
    return null;
  }

  const name = String(item?.name || item?.templeName || `Temple ${orgId}`);
  const location = buildTempleLocation(item);
  const bookingUrl = String(item?.bookingUrl || DEFAULT_BOOKING_URL);

  return {
    id: String(orgId),
    orgId,
    name,
    location,
    bookingUrl
  };
}

async function requestTempleSearch(query, paramName) {
  const url = new URL(TEMPLE_SEARCH_FALLBACK_ENDPOINT);
  url.searchParams.set(paramName, query);

  const response = await fetch(url.toString(), {
    method: 'GET',
    credentials: 'include',
    headers: {
      Accept: 'application/json, text/plain, */*'
    }
  });

  if (!response.ok) {
    throw new Error(`Temple search failed (${response.status})`);
  }

  return response.json();
}

function parseTempleDictionary(messages) {
  const templeMap = new Map();

  for (const [key, value] of Object.entries(messages || {})) {
    const nameMatch = /^temple\.name\.(\d+)$/.exec(key);
    if (nameMatch) {
      const orgId = Number(nameMatch[1]);
      if (!Number.isFinite(orgId) || orgId <= 0) {
        continue;
      }
      const existing = templeMap.get(orgId) || {};
      templeMap.set(orgId, {
        ...existing,
        id: String(orgId),
        orgId,
        name: String(value || `Temple ${orgId}`),
        bookingUrl: DEFAULT_BOOKING_URL
      });
      continue;
    }

    const locationMatch = /^temple\.location\.(\d+)$/.exec(key);
    if (locationMatch) {
      const orgId = Number(locationMatch[1]);
      if (!Number.isFinite(orgId) || orgId <= 0) {
        continue;
      }
      const existing = templeMap.get(orgId) || {};
      templeMap.set(orgId, {
        ...existing,
        id: String(orgId),
        orgId,
        location: String(value || ''),
        bookingUrl: DEFAULT_BOOKING_URL
      });
    }
  }

  return Array.from(templeMap.values())
    .filter((item) => item.orgId && item.name)
    .sort((a, b) => a.name.localeCompare(b.name));
}

async function fetchTempleDictionary() {
  if (Array.isArray(templeDictionaryCache)) {
    return templeDictionaryCache;
  }

  try {
    const response = await fetch(TEMPLE_MESSAGES_ENDPOINT, {
      method: 'POST',
      credentials: 'include',
      headers: {
        Accept: 'application/json, text/plain, */*',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(LANGUAGE_MESSAGES_PAYLOAD)
    });

    if (!response.ok) {
      templeDictionaryCache = [];
      return [];
    }

    const json = await response.json();
    const parsed = parseTempleDictionary(json?.messages);
    if (parsed.length > 0) {
      templeDictionaryCache = parsed;
      return parsed;
    }
  } catch (_error) {
    templeDictionaryCache = [];
    return [];
  }

  templeDictionaryCache = [];
  return [];
}

async function fetchTempleSuggestions(query) {
  if (!query || query.trim().length < 2) {
    return [];
  }

  const trimmed = query.trim();
  const normalizedQuery = trimmed.toLowerCase();

  try {
    const dictionary = await fetchTempleDictionary();
    const dictionaryMatches = dictionary.filter((temple) => {
      const haystack = `${temple.name} ${temple.location || ''}`.toLowerCase();
      return haystack.includes(normalizedQuery);
    });

    if (dictionaryMatches.length > 0) {
      return dictionaryMatches.slice(0, 20);
    }
  } catch (_error) {
    // Fallback endpoint below.
  }

  let payload = null;
  try {
    payload = await requestTempleSearch(trimmed, 'q');
  } catch (_error) {
    try {
      payload = await requestTempleSearch(trimmed, 'search');
    } catch (__error) {
      return [];
    }
  }

  const rawItems = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.temples)
      ? payload.temples
      : Array.isArray(payload?.results)
        ? payload.results
        : [];

  return rawItems.map(normalizeTempleResult).filter(Boolean);
}

function TempleCard({ temple, appointmentTypeLabel }) {
  const openings = (temple.openings || []).slice(0, NEXT_OPENINGS_COUNT);

  const openBooking = () => {
    if (!temple.bookingUrl) {
      return;
    }
    chrome.tabs.create({ url: temple.bookingUrl });
  };

  return (
    <section className="temple-card">
      <div>
        <h2>{temple.name}</h2>
        <p className="small">{temple.location || 'Location unavailable'}</p>
      </div>
      {openings.length > 0 ? (
        <>
          <p className="appointment-type-title">Type: {appointmentTypeLabel}</p>
          <ul className="openings">
            {openings.map((opening) => (
              <li key={`${temple.id}:${opening.startISO}:${opening.appointmentTimeId || ''}`}>
                <span>{formatDate(opening.startISO)}</span>
                <span>
                  {Number.isFinite(Number(opening.maleAvailableSeats)) || Number.isFinite(Number(opening.femaleAvailableSeats))
                    ? ` (M: ${Number.isFinite(Number(opening.maleAvailableSeats)) ? Number(opening.maleAvailableSeats) : '-'} / F: ${Number.isFinite(Number(opening.femaleAvailableSeats)) ? Number(opening.femaleAvailableSeats) : '-'} available)`
                    : Number.isFinite(Number(opening.availableSeats))
                      ? ` (${Number(opening.availableSeats)} available)`
                      : ''}
                </span>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="small">No openings currently detected for this temple.</p>
      )}
      <button className="link-button" onClick={openBooking} disabled={!temple.bookingUrl}>
        Open booking page
      </button>
    </section>
  );
}

function App() {
  const [loading, setLoading] = useState(true);
  const [checkingAvailability, setCheckingAvailability] = useState(false);
  const [error, setError] = useState('');
  const [state, setState] = useState(null);

  const [devMode, setDevMode] = useState(true);
  const [availableDate, setAvailableDate] = useState('');
  const [availableStartTime, setAvailableStartTime] = useState('');
  const [availableEndTime, setAvailableEndTime] = useState('');
  const [selectedAppointmentType, setSelectedAppointmentType] = useState('PROXY_ENDOWMENT');
  const [templesInput, setTemplesInput] = useState([]);

  const [searchQuery, setSearchQuery] = useState('');
  const [searchingTemples, setSearchingTemples] = useState(false);
  const [searchResults, setSearchResults] = useState([]);

  const loadState = async () => {
    setLoading(true);
    setError('');
    const response = await sendMessage({ type: 'GET_STATE' });
    if (!response?.ok) {
      setError(response?.error || 'Failed to fetch extension state.');
      setLoading(false);
      return;
    }

    const settings = response.data.settings;
    setState(response.data);
    setDevMode(Boolean(settings.devMode));
    setAvailableDate(settings.availableDate || settings.availableStartDate || '');
    setAvailableStartTime(settings.availableStartTime || '');
    setAvailableEndTime(settings.availableEndTime || '');
    const selectedTypes = Array.isArray(settings.appointmentTypes) && settings.appointmentTypes.length > 0
      ? settings.appointmentTypes
      : ['PROXY_ENDOWMENT'];
    setSelectedAppointmentType(selectedTypes[0] || 'PROXY_ENDOWMENT');

    const incomingTemples = (settings.temples || []).map((temple) => ({
      id: String(temple.id || temple.orgId || ''),
      orgId: String(temple.orgId || ''),
      name: temple.name || '',
      location: temple.location || '',
      bookingUrl: temple.bookingUrl || DEFAULT_BOOKING_URL
    }));
    setTemplesInput(incomingTemples);

    setLoading(false);
  };

  useEffect(() => {
    loadState();
  }, []);

  useEffect(() => {
    let cancelled = false;

    const runSearch = async () => {
      if (searchQuery.trim().length < 2) {
        setSearchResults([]);
        setSearchingTemples(false);
        return;
      }

      setSearchingTemples(true);
      const results = await fetchTempleSuggestions(searchQuery);
      if (!cancelled) {
        setSearchResults(results);
        setSearchingTemples(false);
      }
    };

    const timeoutId = setTimeout(() => {
      runSearch();
    }, 250);

    return () => {
      cancelled = true;
      clearTimeout(timeoutId);
    };
  }, [searchQuery]);

  const removeSelectedTemple = (orgIdToRemove) => {
    setTemplesInput((previous) => previous.filter((row) => Number(row.orgId) !== Number(orgIdToRemove)));
  };

  const addTempleFromSearch = (temple) => {
    setTemplesInput((previous) => {
      const exists = previous.some((row) => Number(row.orgId) === Number(temple.orgId));
      if (exists) {
        return previous;
      }

      const nextTemple = {
        id: String(temple.id || temple.orgId),
        orgId: String(temple.orgId),
        name: temple.name,
        location: temple.location || '',
        bookingUrl: temple.bookingUrl || DEFAULT_BOOKING_URL
      };

      return [...previous, nextTemple];
    });
  };

  const checkAvailability = async () => {
    setCheckingAvailability(true);
    setError('');

    const temples = sanitizeTemples(templesInput);
    if (temples.length === 0) {
      setError('Select at least one temple to query.');
      setCheckingAvailability(false);
      return;
    }

    if (!selectedAppointmentType) {
      setError('Select an appointment type.');
      setCheckingAvailability(false);
      return;
    }

    const payload = {
      devMode: Boolean(devMode),
      temples,
      templeIds: temples.map((temple) => temple.id),
      templeOrgIds: temples.map((temple) => temple.orgId),
      templeOrgId: 0,
      availableDate,
      availableStartDate: '',
      availableEndDate: '',
      availableStartTime,
      availableEndTime,
      appointmentTypes: [selectedAppointmentType],
      startDate: ''
    };

    const response = await sendMessage({
      type: 'UPDATE_SETTINGS',
      payload
    });

    if (!response?.ok) {
      setError(response?.error || 'Failed to update settings.');
      setCheckingAvailability(false);
      return;
    }

    const refreshResponse = await sendMessage({ type: 'REFRESH_NOW' });
    if (!refreshResponse?.ok) {
      setError(refreshResponse?.error || 'Refresh failed.');
      setCheckingAvailability(false);
      return;
    }

    setState(refreshResponse.data);
    setCheckingAvailability(false);
  };

  const temples = useMemo(() => state?.latestResults?.temples || [], [state]);
  const selectedAppointmentTypeLabel = formatAppointmentTypeLabel(selectedAppointmentType);

  if (loading) {
    return <p className="small">Loading temple watcher state...</p>;
  }

  return (
    <main>
      <h1>Temple Appointment Watcher</h1>

      <section className="status">
        <p className="small">Last poll: {formatDate(state?.runtimeState?.lastPollAtISO)}</p>
        <p className="small">Last success: {formatDate(state?.runtimeState?.lastSuccessAtISO)}</p>
        <p className="small">Consecutive errors: {state?.runtimeState?.consecutiveErrors ?? 0}</p>
      </section>

      <section className="controls">
        <div className="controls-row">
          <label htmlFor="devMode">Dev logging</label>
          <input
            id="devMode"
            type="checkbox"
            checked={devMode}
            onChange={(event) => setDevMode(event.target.checked)}
          />
        </div>

        <div>
          <label htmlFor="availableDate">Reservation date</label>
          <input
            id="availableDate"
            type="date"
            value={availableDate}
            onChange={(event) => setAvailableDate(event.target.value)}
          />
        </div>

        <div className="time-row">
          <div>
            <label htmlFor="availableStartTime">Available from time</label>
            <input
              id="availableStartTime"
              type="time"
              value={availableStartTime}
              onChange={(event) => setAvailableStartTime(event.target.value)}
            />
          </div>
          <div>
            <label htmlFor="availableEndTime">Available to time</label>
            <input
              id="availableEndTime"
              type="time"
              value={availableEndTime}
              onChange={(event) => setAvailableEndTime(event.target.value)}
            />
          </div>
        </div>

        <div>
          <p className="small">Appointment type</p>
          <div className="type-filter-grid">
            {APPOINTMENT_TYPE_OPTIONS.map((option) => (
              <label key={option.value} className="type-option">
                <input
                  type="radio"
                  name="appointmentType"
                  checked={selectedAppointmentType === option.value}
                  onChange={() => setSelectedAppointmentType(option.value)}
                />
                {option.label}
              </label>
            ))}
          </div>
        </div>

        <div className="temple-search">
          <label htmlFor="templeSearchInput">Find temples by name</label>
          <input
            id="templeSearchInput"
            type="text"
            placeholder="Type temple name (example: Provo)"
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
          />
          {searchingTemples ? <p className="small">Searching temples...</p> : null}
          {searchQuery.trim().length >= 2 && !searchingTemples && searchResults.length === 0 ? (
            <p className="small">No temple matches found.</p>
          ) : null}
          {searchResults.length > 0 ? (
            <div className="search-results">
              {searchResults.slice(0, 8).map((temple) => (
                <button
                  type="button"
                  className="search-result-item"
                  key={`search-${temple.orgId}`}
                  onClick={() => addTempleFromSearch(temple)}
                >
                  <span>{temple.name}</span>
                </button>
              ))}
            </div>
          ) : null}
        </div>

        <div>
          <p className="small">Temples to query</p>
          <div className="selected-temples">
            {templesInput.length > 0 ? (
              templesInput.map((temple) => (
                <div className="selected-temple-item" key={`selected-${temple.orgId}`}>
                  <span>{temple.name}</span>
                  <button
                    className="danger"
                    type="button"
                    onClick={() => removeSelectedTemple(temple.orgId)}
                  >
                    Remove
                  </button>
                </div>
              ))
            ) : (
              <p className="small">No temples selected yet.</p>
            )}
          </div>
        </div>

        <div className="controls-row">
          <button className="primary" onClick={checkAvailability} disabled={checkingAvailability}>
            {checkingAvailability ? 'Checking...' : 'Check availability'}
          </button>
        </div>
      </section>

      {error ? <p className="error">{error}</p> : null}

      <section className="temple-list">
        {temples.length > 0 ? (
          temples.map((temple) => (
            <TempleCard
              key={temple.id}
              temple={temple}
              appointmentTypeLabel={selectedAppointmentTypeLabel}
            />
          ))
        ) : (
          <p className="small">No matching openings yet for your selected temples/date/time/types.</p>
        )}
      </section>
    </main>
  );
}

const root = createRoot(document.getElementById('root'));
root.render(<App />);
