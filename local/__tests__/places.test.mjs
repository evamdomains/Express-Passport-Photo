import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { listen } from '../services/http.mjs';
import { createPlacesService } from '../services/places.mjs';

let server;
before(async () => (server = await listen([createPlacesService({ log: { info() {} } })])));
after(() => server.close());

const call = async (pathname, params) =>
  (await fetch(`${server.url}/google/maps/api/${pathname}/json?${new URLSearchParams(params)}`)).json();
const geocode = (address) => call('geocode', { address, key: 'local' });

/** The same two calls, in the same order, as src/lib/google-places.ts. */
async function findStores(zip, keyword, radius = 16093) {
  const { lat, lng } = (await geocode(zip)).results[0].geometry.location;
  const data = await call('place/nearbysearch', { location: `${lat},${lng}`, radius, keyword, type: 'pharmacy', key: 'local' });
  return data.results.map((place) => ({ ...place, miles: milesBetween({ lat, lng }, place.geometry.location) }));
}

/** The app's own distance formula. */
function milesBetween(a, b) {
  const rad = (degrees) => (degrees * Math.PI) / 180;
  const h =
    Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h)) * 0.621371;
}

test('stores are clearly samples, near the ZIP, nearest first', async () => {
  for (const zip of ['30004', '00501', '99950', '10001', '94103']) {
    for (const [keyword, name] of [['CVS pharmacy', 'CVS Pharmacy'], ['Walgreens photo printing', 'Walgreens']]) {
      const stores = await findStores(zip, keyword);
      assert.equal(stores.length, 3);
      stores.forEach((store, i) => {
        assert.equal(store.name, `${name} (sample store ${i + 1})`);
        assert.equal(store.vicinity, `Sample address near ${zip}, not a real store`);
        assert.ok(store.miles > 0.3 && store.miles < 10, `${store.miles} miles`);
        if (i) assert.ok(store.miles > stores[i - 1].miles);
      });
    }
  }
});

test('a ZIP always gives the same stores, and every store can be told apart', async () => {
  assert.deepEqual(await findStores('30004', 'CVS pharmacy'), await findStores('30004', 'CVS photo printing'));

  const all = [...(await findStores('30004', 'CVS')), ...(await findStores('30004', 'Walgreens')), ...(await findStores('30005', 'CVS'))];
  assert.equal(new Set(all.map((store) => store.place_id)).size, 9);
  assert.ok(new Set(all.map((store) => store.miles.toFixed(1))).size > 4);
});

test('the search radius is respected', async () => {
  const near = await findStores('30004', 'CVS', 3 * 1609.34);
  assert.ok(near.length < 3);
  assert.ok(near.every((store) => store.miles <= 3.01));
});

test('unknown places and bad requests use Google statuses', async () => {
  assert.deepEqual(await geocode('00000'), { results: [], status: 'ZERO_RESULTS' });
  assert.equal((await geocode('nowhere')).status, 'ZERO_RESULTS');
  assert.equal((await geocode('')).status, 'INVALID_REQUEST');
  const search = (params) => call('place/nearbysearch', { location: '38,-99.96', radius: 1000, keyword: 'CVS', ...params });
  assert.equal((await search({ keyword: 'FedEx' })).status, 'ZERO_RESULTS');
  assert.equal((await search({ location: 'x' })).status, 'INVALID_REQUEST');
  assert.equal((await search({ radius: '' })).status, 'INVALID_REQUEST');
});
