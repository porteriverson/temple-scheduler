const NOTIFICATION_TTL_MS = 6 * 60 * 60 * 1000;
const BACKOFF_BASE_MS = 60 * 1000;
const BACKOFF_CAP_MS = 15 * 60 * 1000;

export const DEFAULT_SETTINGS = {
  devMode: true,
  templeIds: [],
  temples: [],
  templeOrgId: 0,
  templeOrgIds: [],
  gender: 'MALE',
  appointmentTypes: ['PROXY_ENDOWMENT'],
  actionSource: 'WEB',
  inclSpouse: true,
  excludePatronList: true,
  isGuestConfirmation: false,
  onlineAvailabilityOnly: true,
  availableDate: '',
  availableStartTime: '',
  availableEndTime: '',
  startDate: '',
  endDate: ''
};

export const DEFAULT_RESULTS = {
  fetchedAtISO: null,
  temples: []
};

export const DEFAULT_RUNTIME_STATE = {
  lastPollAtISO: null,
  lastSuccessAtISO: null,
  nextAllowedPollAtMs: 0,
  consecutiveErrors: 0,
  nextDelayMs: 0,
  lastError: ''
};

function toArray(value) {
  return Array.isArray(value) ? value : [];
}

function openingKey(templeId, opening) {
  const suffix = opening.appointmentTimeId ? `::${opening.appointmentTimeId}` : '';
  return `${templeId}::${opening.startISO}${suffix}`;
}

function parseIso(value) {
  if (!value || typeof value !== 'string') {
    return null;
  }
  const timestamp = Date.parse(value);
  return Number.isNaN(timestamp) ? null : new Date(timestamp).toISOString();
}

function resolveAppointmentType(session, settings) {
  return String(session?.appointmentType || settings?.appointmentTypes?.[0] || '').toUpperCase();
}

function makeTempleMap(temples) {
  const map = new Map();
  for (const temple of toArray(temples)) {
    if (!temple || !temple.id) {
      continue;
    }
    map.set(temple.id, temple);
  }
  return map;
}

function cleanExpiredNotifiedEntries(notifiedIndex, nowMs) {
  const cleaned = {};
  for (const [key, expiresAt] of Object.entries(notifiedIndex || {})) {
    if (typeof expiresAt === 'number' && expiresAt > nowMs) {
      cleaned[key] = expiresAt;
    }
  }
  return cleaned;
}

function buildTempleRecord(temple, openings) {
  return {
    id: String(temple.id || ''),
    name: String(temple.name || temple.id || 'Unknown Temple'),
    location: String(temple.location || ''),
    bookingUrl: String(temple.bookingUrl || ''),
    openings
  };
}

function parseTimeToMinutes(value) {
  if (typeof value !== 'string' || !/^\d{2}:\d{2}$/.test(value)) {
    return null;
  }
  const [hours, minutes] = value.split(':').map(Number);
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) {
    return null;
  }
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) {
    return null;
  }
  return (hours * 60) + minutes;
}

function isSessionWithinAvailability(sessionStartIso, settings) {
  const sessionDate = new Date(sessionStartIso);
  if (Number.isNaN(sessionDate.getTime())) {
    return false;
  }

  const selectedDate = settings.availableDate || settings.availableStartDate || '';
  const toDateBoundary = (dateValue, endOfDay = false) => {
    if (typeof dateValue !== 'string' || dateValue.length === 0) {
      return null;
    }
    const suffix = endOfDay ? 'T23:59:59.999' : 'T00:00:00.000';
    const parsed = new Date(`${dateValue}${suffix}`);
    return Number.isNaN(parsed.getTime()) ? null : parsed.getTime();
  };

  const startDateMs = toDateBoundary(selectedDate, false);
  const endDateMs = toDateBoundary(selectedDate, true);
  const sessionMs = sessionDate.getTime();

  if (startDateMs !== null && sessionMs < startDateMs) {
    return false;
  }
  if (endDateMs !== null && sessionMs > endDateMs) {
    return false;
  }

  const startMinutes = parseTimeToMinutes(settings.availableStartTime);
  const endMinutes = parseTimeToMinutes(settings.availableEndTime);
  if (startMinutes === null || endMinutes === null) {
    return true;
  }

  const sessionMinutes = (sessionDate.getHours() * 60) + sessionDate.getMinutes();
  if (startMinutes <= endMinutes) {
    return sessionMinutes >= startMinutes && sessionMinutes <= endMinutes;
  }

  return sessionMinutes >= startMinutes || sessionMinutes <= endMinutes;
}

function getSchedulingAvailableSeats(session, settings) {
  const appointmentType = resolveAppointmentType(session, settings);
  if (appointmentType === 'PROXY_ENDOWMENT') {
    const endowmentSeatsCandidates = [
      session?.details?.onlineSeatsAvailable,
      session?.onlineSeatsAvailable
    ];
    for (const candidate of endowmentSeatsCandidates) {
      const parsed = toNonNegativeSeatCount(candidate);
      if (parsed !== null) {
        return parsed;
      }
    }
  }

  if (appointmentType === 'PROXY_BAPTISM') {
    const baptismSeatsCandidates = [
      session?.details?.seatsAvailable,
      session?.seatsAvailable
    ];
    for (const candidate of baptismSeatsCandidates) {
      const numeric = Number(candidate);
      if (Number.isFinite(numeric)) {
        return numeric;
      }
    }
  }

  if (appointmentType === 'PROXY_SEALING') {
    const sealingSeatsCandidates = [
      session?.details?.seatsAvailable,
      session?.seatsAvailable
    ];
    for (const candidate of sealingSeatsCandidates) {
      const numeric = Number(candidate);
      if (Number.isFinite(numeric)) {
        return numeric;
      }
    }
  }

  const candidates = [
    session?.remainingOnlineSeatsAvailable,
    session?.onlineSeatsAvailable,
    session?.remainingSeatsAvailable,
    session?.seatsAvailable,
    session?.availableSeats,
    session?.remainingCapacity,
    session?.availableCapacity,
    session?.details?.remainingOnlineSeatsAvailable,
    session?.details?.onlineSeatsAvailable,
    session?.details?.remainingSeatsAvailable,
    session?.details?.seatsAvailable,
    session?.details?.availableSeats,
    session?.details?.remainingCapacity,
    session?.details?.availableCapacity
  ];

  for (const candidate of candidates) {
    const numeric = Number(candidate);
    if (Number.isFinite(numeric)) {
      return numeric;
    }
  }

  return null;
}

function toNonNegativeSeatCount(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return null;
  }
  return Math.max(0, Math.floor(numeric));
}

function getReservedCountForAppointment(reservedValue, appointmentTimeId) {
  if (reservedValue && typeof reservedValue === 'object' && !Array.isArray(reservedValue)) {
    const byAppointment = Number(reservedValue[String(appointmentTimeId)]);
    if (Number.isFinite(byAppointment)) {
      return byAppointment;
    }
  }

  const direct = Number(reservedValue);
  if (Number.isFinite(direct)) {
    return direct;
  }

  return null;
}

function getGenderSchedulingSeats(session, settings) {
  const maleCandidates = [
    session?.remainingOnlineMaleSeatsAvailable,
    session?.onlineMaleSeatsAvailable,
    session?.maleSeatsAvailable,
    session?.availableMaleSeats,
    session?.details?.remainingOnlineMaleSeatsAvailable,
    session?.details?.onlineMaleSeatsAvailable,
    session?.details?.maleSeatsAvailable,
    session?.details?.availableMaleSeats
  ];
  const femaleCandidates = [
    session?.remainingOnlineFemaleSeatsAvailable,
    session?.onlineFemaleSeatsAvailable,
    session?.femaleSeatsAvailable,
    session?.availableFemaleSeats,
    session?.details?.remainingOnlineFemaleSeatsAvailable,
    session?.details?.onlineFemaleSeatsAvailable,
    session?.details?.femaleSeatsAvailable,
    session?.details?.availableFemaleSeats
  ];

  let male = null;
  for (const value of maleCandidates) {
    const parsed = toNonNegativeSeatCount(value);
    if (parsed !== null) {
      male = parsed;
      break;
    }
  }

  let female = null;
  for (const value of femaleCandidates) {
    const parsed = toNonNegativeSeatCount(value);
    if (parsed !== null) {
      female = parsed;
      break;
    }
  }

  const sessionAppointmentType = resolveAppointmentType(session, settings);
  if (sessionAppointmentType === 'PROXY_INITIATORY') {
    // For initiatory, derive "available for scheduling" from adjusted capacity
    // minus online reserved count for this appointment slot.
    const appointmentTimeId = session?.appointmentTimeId;
    const adjustedMaleCapacity = Number(session?.details?.adjustedMaleCapacity);
    const adjustedFemaleCapacity = Number(session?.details?.adjustedFemaleCapacity);
    const reservedMale = getReservedCountForAppointment(session?.details?.onlineMaleReservedCount, appointmentTimeId);
    const reservedFemale = getReservedCountForAppointment(session?.details?.onlineFemaleReservedCount, appointmentTimeId);

    if (Number.isFinite(adjustedMaleCapacity) && Number.isFinite(reservedMale)) {
      male = Math.max(0, Math.floor(adjustedMaleCapacity - reservedMale));
    }
    if (Number.isFinite(adjustedFemaleCapacity) && Number.isFinite(reservedFemale)) {
      female = Math.max(0, Math.floor(adjustedFemaleCapacity - reservedFemale));
    }
  }

  return {
    maleAvailableSeats: male,
    femaleAvailableSeats: female
  };
}

function hasAvailableCapacity(session, settings) {
  const explicitUnavailableFlags = [
    session?.scheduleIsAvailableOnline,
    session?.isAvailableOnline,
    session?.isAvailable,
    session?.available,
    session?.details?.scheduleIsAvailableOnline,
    session?.details?.isAvailableOnline,
    session?.details?.isAvailable,
    session?.details?.available
  ];

  if (explicitUnavailableFlags.some((value) => value === false)) {
    return false;
  }

  const schedulingSeats = getSchedulingAvailableSeats(session, settings);
  const genderSeats = getGenderSchedulingSeats(session, settings);
  const hasOverallCount = typeof schedulingSeats === 'number';
  const hasMaleCount = typeof genderSeats.maleAvailableSeats === 'number';
  const hasFemaleCount = typeof genderSeats.femaleAvailableSeats === 'number';

  const appointmentType = resolveAppointmentType(session, settings);
  if (appointmentType === 'PROXY_ENDOWMENT') {
    return hasOverallCount && schedulingSeats > 0;
  }

  if (appointmentType === 'PROXY_BAPTISM') {
    return hasOverallCount && schedulingSeats > 0;
  }
  if (appointmentType === 'PROXY_SEALING') {
    return hasOverallCount && schedulingSeats > 0;
  }

  const selectedGender = String(settings?.gender || '').toUpperCase();
  if (selectedGender === 'MALE' && hasMaleCount) {
    return genderSeats.maleAvailableSeats > 0;
  }
  if (selectedGender === 'FEMALE' && hasFemaleCount) {
    return genderSeats.femaleAvailableSeats > 0;
  }

  if (hasMaleCount || hasFemaleCount) {
    return (genderSeats.maleAvailableSeats || 0) > 0 || (genderSeats.femaleAvailableSeats || 0) > 0;
  }

  if (hasOverallCount) {
    return schedulingSeats > 0;
  }

  return false;
}

function getSessionStartISO(session) {
  return parseIso(
    session?.time
    || session?.startTime
    || session?.startISO
    || session?.start
    || session?.dateTime
    || session?.startDateTime
  );
}

function getSessionEndISO(session) {
  return parseIso(
    session?.endTime
    || session?.endISO
    || session?.end
    || session?.endDateTime
  );
}

export function computeNextDelayMs(consecutiveErrors) {
  if (consecutiveErrors <= 0) {
    return BACKOFF_BASE_MS;
  }

  const rawDelay = BACKOFF_BASE_MS * (2 ** consecutiveErrors);
  const cappedDelay = Math.min(BACKOFF_CAP_MS, rawDelay);
  const jitter = Math.floor(cappedDelay * Math.random() * 0.15);
  return cappedDelay + jitter;
}

export function normalizeResponse(raw, settings) {
  const configuredTemples = toArray(settings.temples);
  const configuredTempleMap = makeTempleMap(configuredTemples);
  const selectedTempleIds = new Set(toArray(settings.templeIds).map(String));
  const resultsByTempleId = new Map();

  const rawTemples = toArray(raw?.temples);

  for (const templeRaw of rawTemples) {
    const templeId = String(templeRaw?.id || '');
    if (!templeId) {
      continue;
    }
    if (selectedTempleIds.size > 0 && !selectedTempleIds.has(templeId)) {
      continue;
    }

    const configuredTemple = configuredTempleMap.get(templeId) || {};
    const openings = toArray(templeRaw?.openings)
      .map((opening) => {
        const startISO = parseIso(opening?.startISO || opening?.start || opening?.startTime);
        const endISO = parseIso(opening?.endISO || opening?.end || opening?.endTime);
        if (!startISO) {
          return null;
        }
        return {
          startISO,
          ...(endISO ? { endISO } : {})
        };
      })
      .filter(Boolean)
      .sort((a, b) => Date.parse(a.startISO) - Date.parse(b.startISO));

    const mergedTemple = {
      id: templeId,
      name: templeRaw?.name || configuredTemple.name || templeId,
      location: templeRaw?.location || configuredTemple.location || '',
      bookingUrl: templeRaw?.bookingUrl || configuredTemple.bookingUrl || ''
    };

    resultsByTempleId.set(templeId, buildTempleRecord(mergedTemple, openings));
  }

  for (const configuredTemple of configuredTemples) {
    const templeId = String(configuredTemple?.id || '');
    if (!templeId || resultsByTempleId.has(templeId)) {
      continue;
    }
    if (selectedTempleIds.size > 0 && !selectedTempleIds.has(templeId)) {
      continue;
    }
    resultsByTempleId.set(
      templeId,
      buildTempleRecord(configuredTemple, [])
    );
  }

  const rawSessions = toArray(raw?.sessions);
  const sessionFilterStats = {
    totalSessions: rawSessions.length,
    missingTempleOrgId: 0,
    notSelectedTemple: 0,
    unavailableCapacity: 0,
    missingStartTime: 0,
    outsideAvailabilityWindow: 0,
    accepted: 0
  };

  for (const session of rawSessions) {
    const templeOrgId = String(session?.templeOrgId || '');
    if (!templeOrgId) {
      sessionFilterStats.missingTempleOrgId += 1;
      continue;
    }

    const configuredTemple = configuredTemples.find(
      (temple) => String(temple?.orgId || '') === templeOrgId || String(temple?.id || '') === templeOrgId
    );

    const resolvedTempleId = String(configuredTemple?.id || templeOrgId);
    const isSelected =
      selectedTempleIds.size === 0
      || selectedTempleIds.has(resolvedTempleId)
      || selectedTempleIds.has(templeOrgId);

    if (!isSelected) {
      sessionFilterStats.notSelectedTemple += 1;
      continue;
    }

    if (!hasAvailableCapacity(session, settings)) {
      sessionFilterStats.unavailableCapacity += 1;
      continue;
    }

    const startISO = getSessionStartISO(session);
    const endISO = getSessionEndISO(session);
    if (!startISO) {
      sessionFilterStats.missingStartTime += 1;
      continue;
    }
    if (!isSessionWithinAvailability(startISO, settings)) {
      sessionFilterStats.outsideAvailabilityWindow += 1;
      continue;
    }

    const schedulingSeats = getSchedulingAvailableSeats(session, settings);
    const genderSeats = getGenderSchedulingSeats(session, settings);
    const opening = {
      startISO,
      ...(endISO ? { endISO } : {}),
      ...(session?.appointmentTimeId ? { appointmentTimeId: String(session.appointmentTimeId) } : {}),
      ...(schedulingSeats !== null
        ? { availableSeats: schedulingSeats }
        : {}),
      ...(genderSeats.maleAvailableSeats !== null
      && genderSeats.maleAvailableSeats > 0
        ? { maleAvailableSeats: genderSeats.maleAvailableSeats }
        : {}),
      ...(genderSeats.femaleAvailableSeats !== null
      && genderSeats.femaleAvailableSeats > 0
        ? { femaleAvailableSeats: genderSeats.femaleAvailableSeats }
        : {})
    };

    if (!resultsByTempleId.has(resolvedTempleId)) {
      resultsByTempleId.set(
        resolvedTempleId,
        buildTempleRecord(
          {
            id: resolvedTempleId,
            name: configuredTemple?.name || `Temple ${templeOrgId}`,
            location: configuredTemple?.location || '',
            bookingUrl: configuredTemple?.bookingUrl || 'https://www.churchofjesuschrist.org/temples/schedule/appointment?lang=eng'
          },
          []
        )
      );
    }

    resultsByTempleId.get(resolvedTempleId).openings.push(opening);
    sessionFilterStats.accepted += 1;
  }

  for (const temple of resultsByTempleId.values()) {
    temple.openings.sort((a, b) => Date.parse(a.startISO) - Date.parse(b.startISO));
  }

  return {
    fetchedAtISO: new Date().toISOString(),
    temples: Array.from(resultsByTempleId.values()),
    filterStats: sessionFilterStats
  };
}

export function diffOpenings(previousResults, latestResults, notifiedIndex, nowMs = Date.now()) {
  const previousTempleMap = makeTempleMap(previousResults?.temples);
  const cleanedNotifiedIndex = cleanExpiredNotifiedEntries(notifiedIndex, nowMs);
  const nextNotifiedIndex = { ...cleanedNotifiedIndex };

  const notifications = [];

  for (const temple of toArray(latestResults?.temples)) {
    const previousTemple = previousTempleMap.get(temple.id);

    const previousKeys = new Set(
      toArray(previousTemple?.openings).map((opening) => openingKey(temple.id, opening))
    );

    const newOpenings = [];

    for (const opening of toArray(temple.openings)) {
      const key = openingKey(temple.id, opening);
      if (!previousKeys.has(key) && !nextNotifiedIndex[key]) {
        newOpenings.push(opening);
        nextNotifiedIndex[key] = nowMs + NOTIFICATION_TTL_MS;
      }
    }

    if (newOpenings.length > 0) {
      notifications.push({
        temple,
        newOpenings
      });
    }
  }

  return {
    notifications,
    notifiedIndex: nextNotifiedIndex
  };
}

function buildRequestUrl(settings) {
  /** TODO: verify POLL_URL in case the site changes this endpoint **/
  const POLL_URL = 'https://tos.churchofjesuschrist.org/api/temples/appointment/sessions/search';
  const url = new URL(POLL_URL);
  return url.toString();
}

async function buildRequestHeaders() {
  const headers = {
    Accept: 'application/json, text/plain, */*',
    'Content-Type': 'application/json'
  };

  /** TODO: if endpoint needs CSRF, fetch token from cookie named 'XSRF-TOKEN' or from page meta tag **/
  // Example:
  // const cookie = await chrome.cookies.get({
  //   url: 'https://www.churchofjesuschrist.org',
  //   name: 'XSRF-TOKEN'
  // });
  // if (cookie?.value) {
  //   headers['X-XSRF-TOKEN'] = decodeURIComponent(cookie.value);
  // }

  return headers;
}

function resolveTempleOrgIds(settings) {
  const templeOrgIds = new Set();

  if (Number(settings.templeOrgId) > 0) {
    templeOrgIds.add(Number(settings.templeOrgId));
  }
  for (const orgIdValue of toArray(settings.templeOrgIds)) {
    const orgId = Number(orgIdValue);
    if (Number.isFinite(orgId) && orgId > 0) {
      templeOrgIds.add(orgId);
    }
  }

  const selectedTempleIds = new Set(toArray(settings.templeIds).map(String));
  for (const temple of toArray(settings.temples)) {
    const orgId = Number(temple?.orgId || temple?.id || 0);
    const templeId = String(temple?.id || '');
    const includeTemple = selectedTempleIds.size === 0 || selectedTempleIds.has(templeId) || selectedTempleIds.has(String(orgId));
    if (includeTemple && Number.isFinite(orgId) && orgId > 0) {
      templeOrgIds.add(orgId);
    }
  }

  return Array.from(templeOrgIds.values());
}

function buildSearchStartDate(settings) {
  // Prefer the explicit availability date chosen in the popup.
  const selectedDate = settings.availableDate || settings.availableStartDate || '';
  if (typeof selectedDate === 'string' && selectedDate.length > 0) {
    const parts = selectedDate.split('-').map(Number);
    if (parts.length === 3 && parts.every(Number.isFinite)) {
      const [year, month, day] = parts;
      // Use local noon to avoid UTC day-boundary drift when converted to ISO.
      return new Date(year, month - 1, day, 12, 0, 0, 0).toISOString();
    }
  }

  if (typeof settings.startDate === 'string' && settings.startDate.length > 0) {
    const parsed = new Date(settings.startDate);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toISOString();
    }
  }

  return new Date().toISOString();
}

function buildRequestPayload(settings, templeOrgId) {
  return {
    /** TODO: verify these payload fields against the current request in DevTools **/
    startDate: buildSearchStartDate(settings),
    gender: settings.gender || 'MALE',
    actionSource: settings.actionSource || 'WEB',
    inclSpouse: typeof settings.inclSpouse === 'boolean' ? settings.inclSpouse : true,
    appointmentTypes: Array.isArray(settings.appointmentTypes) && settings.appointmentTypes.length > 0
      ? settings.appointmentTypes
      : ['PROXY_ENDOWMENT'],
    excludePatronList: typeof settings.excludePatronList === 'boolean' ? settings.excludePatronList : true,
    isGuestConfirmation: typeof settings.isGuestConfirmation === 'boolean' ? settings.isGuestConfirmation : false,
    onlineAvailabilityOnly: typeof settings.onlineAvailabilityOnly === 'boolean' ? settings.onlineAvailabilityOnly : true,
    templeOrgId
  };
}

export async function pollOnce({ settings, previousResults, notifiedIndex, runtimeState, logger }) {
  const nowMs = Date.now();
  const nowISO = new Date(nowMs).toISOString();

  const safeSettings = {
    ...DEFAULT_SETTINGS,
    ...(settings || {})
  };

  const safeRuntimeState = {
    ...DEFAULT_RUNTIME_STATE,
    ...(runtimeState || {})
  };

  const log = typeof logger === 'function' ? logger : () => {};

  const prePollRuntimeState = {
    ...safeRuntimeState,
    lastPollAtISO: nowISO
  };

  if (safeRuntimeState.nextAllowedPollAtMs > nowMs) {
    const waitMs = safeRuntimeState.nextAllowedPollAtMs - nowMs;
    log('Poll skipped due to backoff window', { waitMs });
    return {
      ok: true,
      skipped: true,
      latestResults: previousResults || DEFAULT_RESULTS,
      notifiedIndex: notifiedIndex || {},
      runtimeState: prePollRuntimeState
    };
  }

  try {
    const requestUrl = buildRequestUrl(safeSettings);
    const headers = await buildRequestHeaders();
    const templeOrgIds = resolveTempleOrgIds(safeSettings);
    if (templeOrgIds.length === 0) {
      throw new Error('No valid templeOrgId found. Set settings.templeOrgId or temples[].orgId.');
    }

    const allSessions = [];
    for (const templeOrgId of templeOrgIds) {
      const requestPayload = buildRequestPayload(safeSettings, templeOrgId);
      const response = await fetch(requestUrl, {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify(requestPayload)
      });

      const responseText = await response.text();
      let parsedBody = null;
      try {
        parsedBody = responseText ? JSON.parse(responseText) : null;
      } catch (_error) {
        parsedBody = null;
      }

      log('Fetch response received', {
        requestUrl,
        status: response.status,
        requestHeaders: headers,
        requestPayload,
        responseBody: parsedBody || responseText
      });

      if (!response.ok) {
        const error = new Error(`Polling failed with status ${response.status}`);
        error.statusCode = response.status;
        error.responseBody = parsedBody || responseText;
        throw error;
      }

      allSessions.push(...toArray(parsedBody?.sessions));
    }

    const rawBody = { sessions: allSessions };

    const latestResults = normalizeResponse(rawBody, safeSettings);
    const totalOpenings = toArray(latestResults?.temples)
      .reduce((sum, temple) => sum + toArray(temple?.openings).length, 0);
    log('Normalized results summary', {
      rawSessionCount: toArray(rawBody?.sessions).length,
      templeCount: toArray(latestResults?.temples).length,
      openingCount: totalOpenings,
      filterStats: latestResults?.filterStats || null
    });

    const diff = diffOpenings(
      previousResults || DEFAULT_RESULTS,
      latestResults,
      notifiedIndex || {},
      nowMs
    );

    const runtimeStateOut = {
      ...prePollRuntimeState,
      lastSuccessAtISO: nowISO,
      consecutiveErrors: 0,
      nextDelayMs: 0,
      nextAllowedPollAtMs: nowMs,
      lastError: ''
    };

    return {
      ok: true,
      skipped: false,
      latestResults,
      notifiedIndex: diff.notifiedIndex,
      runtimeState: runtimeStateOut,
      notifications: diff.notifications
    };
  } catch (error) {
    const statusCode = error?.statusCode;
    const isRetryableStatus = statusCode === 429 || (typeof statusCode === 'number' && statusCode >= 500);
    const isNetworkError = !statusCode;
    const isRetryable = isRetryableStatus || isNetworkError;

    const nextConsecutiveErrors = safeRuntimeState.consecutiveErrors + 1;
    const backoffDelayMs = isRetryable
      ? computeNextDelayMs(nextConsecutiveErrors)
      : 0;

    const runtimeStateOut = {
      ...prePollRuntimeState,
      consecutiveErrors: nextConsecutiveErrors,
      nextDelayMs: backoffDelayMs,
      nextAllowedPollAtMs: backoffDelayMs > 0 ? nowMs + backoffDelayMs : nowMs,
      lastError: error?.message || 'Unknown polling error'
    };

    log('Polling error', {
      message: runtimeStateOut.lastError,
      statusCode,
      isRetryable,
      nextDelayMs: backoffDelayMs
    });

    return {
      ok: false,
      skipped: false,
      error: runtimeStateOut.lastError,
      latestResults: previousResults || DEFAULT_RESULTS,
      notifiedIndex: cleanExpiredNotifiedEntries(notifiedIndex || {}, nowMs),
      runtimeState: runtimeStateOut,
      notifications: []
    };
  }
}
