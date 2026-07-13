/**
 * Ilyvora Travels — Sky Scrapper (RapidAPI) backend proxy
 * ---------------------------------------------------------------------
 * Why this file exists:
 *   The Sky Scrapper API on RapidAPI (a) requires a secret X-RapidAPI-Key
 *   header that must never be shipped to the browser, and (b) does not
 *   send CORS headers that would allow a browser to call it directly
 *   from your website's origin. This tiny Express server sits between
 *   your static HTML site and RapidAPI: the browser calls THIS server,
 *   this server calls RapidAPI with the secret key, and only the data
 *   the frontend needs is sent back.
 *
 * Endpoints exposed to the frontend:
 *   GET /api/airports?query=Karachi
 *     -> { data: [{ skyId, entityId, title, subtitle }, ...] }
 *
 *   GET /api/flights/search?originSkyId=...&destinationSkyId=...&
 *          originEntityId=...&destinationEntityId=...&date=YYYY-MM-DD&
 *          [returnDate=YYYY-MM-DD]&adults=1&[children=0]&[infants=0]&
 *          cabinClass=economy&currency=USD
 *     -> { data: [{ id, airlineName, airlineLogo, flightNumber, from, to,
 *                   departTime, arriveTime, durationMinutes, stops,
 *                   price, priceFormatted, deepLink, cabin }, ...],
 *          partial: boolean }
 *        `partial: true` means Sky Scrapper hadn't finished streaming in
 *        all results yet when this response was sent (see the note above
 *        the incomplete-status handling in the search route below).
 * ---------------------------------------------------------------------
 */

require('dotenv').config();
const express = require('express');
const cors = require('cors');

// Node 18+ has a global fetch. If you're on an older Node version,
// `npm install node-fetch` and uncomment the line below.
// const fetch = require('node-fetch');

const app = express();

const RAPIDAPI_KEY = process.env.RAPIDAPI_KEY;
const RAPIDAPI_HOST = process.env.RAPIDAPI_HOST || 'sky-scrapper.p.rapidapi.com';
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || '*';
const PORT = process.env.PORT || 8787;
const BASE_URL = `https://${RAPIDAPI_HOST}`;

if (!RAPIDAPI_KEY) {
  console.warn(
    '[ilyvora-proxy] WARNING: RAPIDAPI_KEY is not set. Copy .env.example to ' +
    '.env and paste your Sky Scrapper key from RapidAPI before starting the server.'
  );
}

app.use(cors({ origin: ALLOWED_ORIGIN }));

function skyHeaders() {
  return {
    'X-RapidAPI-Key': RAPIDAPI_KEY,
    'X-RapidAPI-Host': RAPIDAPI_HOST,
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function callSky(url) {
  const response = await fetch(url, { headers: skyHeaders() });
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`Sky Scrapper request failed (${response.status}): ${text.slice(0, 200)}`);
  }
  return response.json();
}

// A short-lived in-memory cache so repeated keystrokes / repeated searches
// for the same route don't burn RapidAPI quota unnecessarily.
const airportCache = new Map();
const AIRPORT_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes

/* --------------------------- Airport lookup --------------------------- */
app.get('/api/airports', async (req, res) => {
  try {
    const query = (req.query.query || '').toString().trim();
    if (query.length < 2) return res.json({ data: [] });

    const cacheKey = query.toLowerCase();
    const cached = airportCache.get(cacheKey);
    if (cached && Date.now() - cached.at < AIRPORT_CACHE_TTL_MS) {
      return res.json({ data: cached.data });
    }

    const url = new URL(`${BASE_URL}/api/v1/flights/searchAirport`);
    url.searchParams.set('query', query);
    url.searchParams.set('locale', 'en-US');

    const json = await callSky(url);
    const raw = Array.isArray(json.data) ? json.data : [];

    const results = raw
      .map((item) => ({
        skyId: item.skyId || item.navigation?.relevantFlightParams?.skyId,
        entityId: item.entityId || item.navigation?.entityId,
        title: item.presentation?.title || item.name || item.presentation?.suggestionTitle,
        subtitle: item.presentation?.subtitle || item.country || '',
      }))
      .filter((a) => a.skyId && a.entityId)
      .slice(0, 8);

    airportCache.set(cacheKey, { data: results, at: Date.now() });
    res.json({ data: results });
  } catch (err) {
    console.error('[ilyvora-proxy] /api/airports error:', err.message);
    res.status(502).json({ error: "Couldn't fetch airport suggestions right now. Please try again." });
  }
});

/* --------------------------- Flight search ---------------------------- */
app.get('/api/flights/search', async (req, res) => {
  try {
    const {
      originSkyId,
      destinationSkyId,
      originEntityId,
      destinationEntityId,
      date,
      returnDate,
      adults = '1',
      children = '0',
      infants = '0',
      cabinClass = 'economy',
      currency = 'USD',
      market = 'en-US',
      countryCode = 'US',
    } = req.query;

    if (!originSkyId || !destinationSkyId || !originEntityId || !destinationEntityId || !date) {
      return res.status(400).json({
        error: 'Missing required search parameters (origin/destination sky+entity IDs and date).',
      });
    }

    const url = new URL(`${BASE_URL}/api/v1/flights/searchFlights`);
    url.searchParams.set('originSkyId', originSkyId);
    url.searchParams.set('destinationSkyId', destinationSkyId);
    url.searchParams.set('originEntityId', originEntityId);
    url.searchParams.set('destinationEntityId', destinationEntityId);
    url.searchParams.set('date', date);
    if (returnDate) url.searchParams.set('returnDate', returnDate);
    url.searchParams.set('adults', String(adults));
    if (Number(children) > 0) url.searchParams.set('children', String(children));
    if (Number(infants) > 0) url.searchParams.set('infants', String(infants));
    url.searchParams.set('cabinClass', cabinClass);
    url.searchParams.set('currency', currency);
    url.searchParams.set('market', market);
    url.searchParams.set('countryCode', countryCode);

    let json = await callSky(url);

    // NOTE on "incomplete" results:
    // Sky Scrapper can stream results progressively — while
    // data.context.status === 'incomplete', more itineraries may still be
    // on the way. This proxy used to poll a `/searchIncomplete` endpoint to
    // wait for the rest, but that endpoint is no longer reachable on the
    // API (RapidAPI now returns 404 for it), and there's no confirmed
    // current replacement in the public docs as of this writing.
    //
    // Rather than fail the whole search over that, we now:
    //   1. Return whatever itineraries came back from the initial call
    //      right away (never leaves the user stuck on the error screen).
    //   2. If the status is still "incomplete", we flag that in the
    //      response as `partial: true` so the frontend can show a
    //      "still loading — refresh in a moment" hint instead of an error.
    //   3. Optionally poll a *different* endpoint if you configure one:
    //      set SKY_INCOMPLETE_PATH in your .env to the real path once you
    //      confirm it in your RapidAPI dashboard's live "Endpoints" list
    //      for Sky Scrapper (e.g. SKY_INCOMPLETE_PATH=/api/v1/flights/searchIncompleteV2).
    //      Leave it unset to skip polling entirely (safe default).
    const incompletePath = process.env.SKY_INCOMPLETE_PATH;
    let attempts = 0;
    while (
      incompletePath &&
      json?.data?.context?.status === 'incomplete' &&
      attempts < 6
    ) {
      const sessionId = json.data.context.sessionId;
      if (!sessionId) break;
      await sleep(1200);
      try {
        const pollUrl = new URL(`${BASE_URL}${incompletePath}`);
        pollUrl.searchParams.set('sessionId', sessionId);
        json = await callSky(pollUrl);
      } catch (pollErr) {
        // If the configured poll endpoint itself fails, stop polling and
        // fall back to whatever data we already have rather than erroring
        // out the whole search.
        console.error('[ilyvora-proxy] incomplete-poll error:', pollErr.message);
        break;
      }
      attempts += 1;
    }

    if (json.status === false) {
      return res.status(502).json({ error: 'Sky Scrapper could not complete this search.' });
    }

    const itineraries = Array.isArray(json.data?.itineraries) ? json.data.itineraries : [];
    const normalized = itineraries.map((it) => normalizeItinerary(it, cabinClass));
    const stillIncomplete = json?.data?.context?.status === 'incomplete';

    res.json({ data: normalized, partial: stillIncomplete });
  } catch (err) {
    console.error('[ilyvora-proxy] /api/flights/search error:', err.message);
    res.status(502).json({ error: 'Unable to search flights right now. Please try again shortly.' });
  }
});

function normalizeItinerary(itinerary, cabinClass) {
  const leg = (itinerary.legs && itinerary.legs[0]) || {};
  const marketingCarrier = leg.carriers?.marketing?.[0] || {};
  const firstSegment = (leg.segments && leg.segments[0]) || {};

  return {
    id: itinerary.id || `${marketingCarrier.name || 'flight'}-${leg.departure || Math.random()}`,
    airlineName: marketingCarrier.name || 'Unknown Airline',
    airlineLogo: marketingCarrier.logoUrl || null,
    flightNumber: firstSegment.flightNumber
      ? `${marketingCarrier.alternateId || ''} ${firstSegment.flightNumber}`.trim()
      : '',
    from: leg.origin?.displayCode || leg.origin?.id || '',
    to: leg.destination?.displayCode || leg.destination?.id || '',
    departTime: formatTime(leg.departure),
    arriveTime: formatTime(leg.arrival),
    durationMinutes: leg.durationInMinutes || 0,
    stops: leg.stopCount ?? (Array.isArray(leg.segments) ? Math.max(leg.segments.length - 1, 0) : 0),
    price: typeof itinerary.price?.raw === 'number' ? itinerary.price.raw : null,
    priceFormatted: itinerary.price?.formatted || '',
    deepLink: itinerary.deepLink || itinerary.price?.deeplink || null,
    cabin: cabinClass,
  };
}

function formatTime(isoString) {
  if (!isoString) return '--:--';
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return '--:--';
  return d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });
}

app.get('/health', (_req, res) => res.json({ ok: true }));

app.listen(PORT, () => {
  console.log(`[ilyvora-proxy] Sky Scrapper proxy listening on http://localhost:${PORT}`);
});
