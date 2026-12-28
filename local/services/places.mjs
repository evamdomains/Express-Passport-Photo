/**
 * Stand-in for the two Google Maps calls behind the store finder.
 *
 * There is no store directory on this Mac, so every result is a SAMPLE and says
 * so in its name and address. Distances are made up but stable for each ZIP, so
 * the store list, the sorting and the selection can all be tried offline.
 */
import { json } from './http.mjs';

const GEOCODE_PATH = '/google/maps/api/geocode/json';
const NEARBY_PATH = '/google/maps/api/place/nearbysearch/json';

const MILES_PER_DEGREE = 69.09;
const METERS_PER_MILE = 1609.34;

/** Real Google never finds this ZIP either, so it shows the app's error path. */
const UNKNOWN_ZIP = '00000';

// Google's store search is given only coordinates, never the ZIP. Packing the
// ZIP's digits into the pretend coordinates lets the search read it back
// without remembering anything between the two calls: 30004 <-> (38.00, -99.96).
const ORIGIN = { lat: 35, lng: -100 };

function zipToPoint(zip) {
  return {
    lat: Number((ORIGIN.lat + Number(zip.slice(0, 3)) / 100).toFixed(2)),
    lng: Number((ORIGIN.lng + Number(zip.slice(3)) / 100).toFixed(2)),
  };
}

function pointToZip({ lat, lng }) {
  const head = Math.round((lat - ORIGIN.lat) * 100);
  const tail = Math.round((lng - ORIGIN.lng) * 100);
  if (!(head >= 0 && head <= 999 && tail >= 0 && tail <= 99)) return null;
  return String(head).padStart(3, '0') + String(tail).padStart(2, '0');
}

/** Same text in, same numbers (0 to 1) out: keeps a ZIP's stores stable. */
function seededRandom(text) {
  let state = 2166136261;
  for (const char of text) state = Math.imul(state ^ char.charCodeAt(0), 16777619);
  return () => {
    state = Math.imul(state ^ (state >>> 15), 2246822519) + 0x6d2b79f5;
    return ((state ^ (state >>> 13)) >>> 0) / 2 ** 32;
  };
}

function sampleStores(chain, center) {
  const zip = pointToZip(center);
  const random = seededRandom(`${chain.id}:${center.lat}:${center.lng}`);

  return [0, 1, 2].map((i) => {
    // Each store is further out than the last, and all stay under 7 miles.
    const miles = 0.4 + i * 2.2 + random() * 1.8;
    const bearing = random() * 2 * Math.PI;
    const latDegrees = (miles / MILES_PER_DEGREE) * Math.cos(bearing);
    const lngDegrees =
      ((miles / MILES_PER_DEGREE) * Math.sin(bearing)) / Math.cos((center.lat * Math.PI) / 180);

    return {
      miles,
      place: {
        place_id: `sample-${chain.id}-${zip ?? 'store'}-${i + 1}`,
        name: `${chain.name} (sample store ${i + 1})`,
        vicinity: `Sample address${zip ? ` near ${zip}` : ''}, not a real store`,
        geometry: { location: { lat: center.lat + latDegrees, lng: center.lng + lngDegrees } },
        // One open, one closed, one unknown, so each badge in the app is seen.
        ...(i < 2 && { opening_hours: { open_now: i === 0 } }),
        business_status: 'OPERATIONAL',
        types: ['pharmacy', 'store', 'point_of_interest', 'establishment'],
      },
    };
  });
}

function geocode(params) {
  const address = params.get('address')?.trim();
  if (!address) return invalid("Missing the 'address' parameter.");
  if (!/^\d{5}$/.test(address) || address === UNKNOWN_ZIP) return found([]);

  return found([
    {
      formatted_address: `Sample location for ${address}`,
      geometry: { location: zipToPoint(address), location_type: 'APPROXIMATE' },
      place_id: `sample-zip-${address}`,
      types: ['postal_code'],
    },
  ]);
}

function nearbySearch(params) {
  const [lat, lng] = (params.get('location') ?? '').split(',').map(Number.parseFloat);
  const radius = Number(params.get('radius'));
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return invalid("Missing the 'location' parameter.");
  if (!(radius > 0)) return invalid("Missing the 'radius' parameter.");

  const keyword = params.get('keyword') ?? '';
  const chain = /walgreens/i.test(keyword)
    ? { id: 'walgreens', name: 'Walgreens' }
    : /cvs/i.test(keyword) && { id: 'cvs', name: 'CVS Pharmacy' };
  if (!chain) return found([]);

  return found(
    sampleStores(chain, { lat, lng })
      .filter(({ miles }) => miles * METERS_PER_MILE <= radius)
      .map(({ place }) => place),
  );
}

// Google answers 200 even for errors; the app reads `status`.
const found = (results) => json({ results, status: results.length ? 'OK' : 'ZERO_RESULTS' });
const invalid = (message) => json({ results: [], status: 'INVALID_REQUEST', error_message: message });

export function createPlacesService({ log = console } = {}) {
  return {
    name: 'places',
    match: (pathname, method) => method === 'GET' && (pathname === GEOCODE_PATH || pathname === NEARBY_PATH),
    handle(request, url) {
      if (url.pathname === NEARBY_PATH) return nearbySearch(url.searchParams);
      log.info?.('[places] Store search: returning sample stores, not real ones');
      return geocode(url.searchParams);
    },
  };
}
