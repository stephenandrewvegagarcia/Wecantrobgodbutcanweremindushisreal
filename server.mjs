import { createServer as createHttpServer } from 'node:http';

const SATNOGS_URL =
  'https://network.satnogs.org/api/observations/?limit=20&ordering=-start';
const HORIZONS_URL = 'https://ssd-api.jpl.nasa.gov/api/horizons.api';
const HORIZONS_TARGETS = new Set(['301', '499', '599']);
const ALLOWED_ORIGINS = new Set([
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  ...(process.env.FRONTEND_ORIGINS || '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean)
]);

function sendJson(response, status, payload) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  response.end(JSON.stringify(payload));
}

async function fetchJson(url, fetchImpl) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 12_000);
  try {
    const response = await fetchImpl(url, { signal: controller.signal });
    if (!response.ok) {
      throw new Error(`Provider returned HTTP ${response.status}`);
    }
    return await response.json();
  } finally {
    clearTimeout(timeoutId);
  }
}

async function getSatnogs(fetchImpl) {
  const payload = await fetchJson(SATNOGS_URL, fetchImpl);
  const observations = Array.isArray(payload)
    ? payload
    : Array.isArray(payload.results)
      ? payload.results
      : null;
  if (!observations) {
    throw new Error('SatNOGS returned an unexpected response format');
  }
  return {
    source: 'SatNOGS Network API',
    fetchedAt: new Date().toISOString(),
    observations
  };
}

async function getHorizons(target, fetchImpl) {
  if (!HORIZONS_TARGETS.has(target)) {
    const error = new Error('Unsupported Horizons target');
    error.statusCode = 400;
    throw error;
  }

  const start = new Date(Date.now() + 60_000);
  const stop = new Date(start.getTime() + 60 * 60_000);
  const formatTime = (date) => date.toISOString().slice(0, 16).replace('T', ' ');
  const params = new URLSearchParams({
    format: 'json',
    COMMAND: target,
    OBJ_DATA: 'NO',
    MAKE_EPHEM: 'YES',
    EPHEM_TYPE: 'OBSERVER',
    CENTER: '500@399',
    START_TIME: formatTime(start),
    STOP_TIME: formatTime(stop),
    STEP_SIZE: '10m',
    QUANTITIES: '1,2,4'
  });

  const payload = await fetchJson(`${HORIZONS_URL}?${params}`, fetchImpl);
  if (payload.error || typeof payload.result !== 'string') {
    throw new Error(payload.error || 'JPL Horizons returned an unexpected response');
  }
  return {
    source: 'NASA/JPL Horizons',
    target,
    center: 'Geocenter',
    fetchedAt: new Date().toISOString(),
    result: payload.result
  };
}

export function createServer({ fetchImpl = fetch } = {}) {
  return createHttpServer(async (request, response) => {
    const origin = request.headers.origin;
    if (ALLOWED_ORIGINS.has(origin)) {
      response.setHeader('Access-Control-Allow-Origin', origin);
      response.setHeader('Vary', 'Origin');
    }
    if (request.method === 'OPTIONS') {
      response.writeHead(204, {
        'Access-Control-Allow-Methods': 'GET, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type'
      });
      response.end();
      return;
    }

    const url = new URL(request.url, 'http://localhost');
    try {
      if (request.method === 'GET' && url.pathname === '/api/health') {
        sendJson(response, 200, { status: 'ok' });
        return;
      }
      if (request.method === 'GET' && url.pathname === '/api/satnogs') {
        sendJson(response, 200, await getSatnogs(fetchImpl));
        return;
      }
      if (request.method === 'GET' && url.pathname === '/api/horizons') {
        sendJson(
          response,
          200,
          await getHorizons(url.searchParams.get('target'), fetchImpl)
        );
        return;
      }
      sendJson(response, 404, { error: 'Route not found' });
    } catch (error) {
      sendJson(response, error.statusCode || 502, {
        error: error.message || 'Astronomy data provider request failed'
      });
    }
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.PORT || 8000);
  const server = createServer();
  server.listen(port, '127.0.0.1', () => {
    console.log(`Astronomy data proxy listening at http://127.0.0.1:${port}`);
  });
}
