import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

const publicOrigin = 'https://dashboard.example.com';
process.env.FRONTEND_ORIGINS = publicOrigin;
const { createServer } = await import('./server.mjs');

let server;
let baseUrl;
const requestedUrls = [];

before(async () => {
  server = createServer({
    fetchImpl: async (url) => {
      requestedUrls.push(new URL(url));
      if (String(url).startsWith('https://network.satnogs.org/')) {
        return Response.json([{ uuid: 'observation-1' }]);
      }
      return Response.json({
        result: '$$SOE\n2026-Dec-25 01:00, 12 34 56.7, +12 34 56\n$$EOE'
      });
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve()))
  );
});

test('SatNOGS route returns provider observations and a fetch timestamp', async () => {
  const response = await fetch(`${baseUrl}/api/satnogs`);
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(payload.source, 'SatNOGS Network API');
  assert.equal(payload.observations[0].uuid, 'observation-1');
  assert.ok(payload.fetchedAt);
});

test('Horizons route sends an allowlisted target to JPL and returns ephemeris', async () => {
  const response = await fetch(`${baseUrl}/api/horizons?target=499`);
  const payload = await response.json();
  const request = requestedUrls.at(-1);

  assert.equal(response.status, 200);
  assert.equal(payload.source, 'NASA/JPL Horizons');
  assert.equal(payload.center, 'Geocenter');
  assert.ok(payload.result.includes('$$SOE'));
  assert.equal(request.hostname, 'ssd-api.jpl.nasa.gov');
  assert.equal(request.searchParams.get('COMMAND'), '499');
});

test('Horizons route rejects arbitrary targets without calling the provider', async () => {
  const callsBefore = requestedUrls.length;
  const response = await fetch(`${baseUrl}/api/horizons?target=499%3Bbad`);
  const payload = await response.json();

  assert.equal(response.status, 400);
  assert.equal(payload.error, 'Unsupported Horizons target');
  assert.equal(requestedUrls.length, callsBefore);
});

test('configured public frontend origin receives CORS permission', async () => {
  const response = await fetch(`${baseUrl}/api/health`, {
    headers: { Origin: publicOrigin }
  });

  assert.equal(response.status, 200);
  assert.equal(response.headers.get('access-control-allow-origin'), publicOrigin);
});
