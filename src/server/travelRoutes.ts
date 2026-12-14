import { Router, Request, Response } from 'express';

// Live China Railway 12306 timetable / remaining-seat search.
// Ticket purchase is deliberately not automated: it needs the traveller's own
// authenticated 12306 session, real-name passenger confirmation and a human
// approval step, so the booking endpoint returns an explicit authorization gate.
export const travelRouter = Router();

const RAIL_BASE = 'https://kyfw.12306.cn';
const STATION_URL = `${RAIL_BASE}/otn/resources/js/framework/station_name.js`;

let stationCache: Map<string, string> | null = null;
let stationCacheAt = 0;

function fail(res: Response, status: number, code: string, message: string) {
  return res.status(status).json({ error: { code, message } });
}

async function loadStations(): Promise<Map<string, string>> {
  if (stationCache && Date.now() - stationCacheAt < 24 * 60 * 60 * 1000) return stationCache;
  const response = await fetch(STATION_URL, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36',
      Referer: `${RAIL_BASE}/otn/leftTicket/init`,
    },
  });
  if (!response.ok) throw new Error(`12306 station list returned ${response.status}`);
  const text = await response.text();
  const map = new Map<string, string>();
  for (const match of text.matchAll(/@[a-z]+\|([^|]+)\|([A-Z]+)\|/g)) {
    const name = match[1].trim();
    const code = match[2].trim();
    map.set(name, code);
    map.set(name.replace(/[东西南北]?站$/, ''), code);
  }
  stationCache = map;
  stationCacheAt = Date.now();
  return map;
}

async function resolveStation(input: string, stations: Map<string, string>): Promise<string> {
  const value = String(input || '').trim();
  if (/^[A-Z]{3}$/.test(value)) return value;
  const direct = stations.get(value) || stations.get(value.replace(/站$/, ''));
  if (direct) return direct;
  const suffix = value.endsWith('站') ? value.slice(0, -1) : `${value}站`;
  const alternate = stations.get(suffix);
  if (alternate) return alternate;
  throw new Error(`Unknown 12306 station: ${value}`);
}

async function fetch12306(path: string, cookie: string) {
  const response = await fetch(`${RAIL_BASE}${path}`, {
    redirect: 'manual',
    headers: {
      'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36',
      Referer: `${RAIL_BASE}/otn/leftTicket/init`,
      Cookie: cookie,
      Accept: 'application/json, text/javascript, */*; q=0.01',
      'X-Requested-With': 'XMLHttpRequest',
    },
  });
  if (response.status >= 300 && response.status < 400) {
    const location = response.headers.get('location');
    if (location) {
      return fetch12306(location.replace(RAIL_BASE, ''), cookie);
    }
  }
  if (!response.ok) throw new Error(`12306 returned ${response.status}`);
  return response.json() as Promise<any>;
}

interface SeatInfo {
  label: string;
  count: string;
}

function seatValue(fields: string[], index: number): string {
  return String(fields[index] || '').trim();
}

function parseSeats(fields: string[]): SeatInfo[] {
  const seats: Array<[string, string]> = [
    ['商务座', seatValue(fields, 32)],
    ['一等座', seatValue(fields, 31)],
    ['二等座', seatValue(fields, 30)],
    ['无座', seatValue(fields, 26)],
    ['硬卧', seatValue(fields, 28)],
    ['软卧', seatValue(fields, 23)],
  ];
  return seats
    .filter(([, count]) => count && count !== '无' && count !== '0')
    .map(([label, count]) => ({ label, count }));
}

async function queryTickets(from: string, to: string, date: string) {
  const stations = await loadStations();
  const fromCode = await resolveStation(from, stations);
  const toCode = await resolveStation(to, stations);
  const init = await fetch(`${RAIL_BASE}/otn/leftTicket/init`, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36',
    },
  });
  const cookies = typeof (init.headers as any).getSetCookie === 'function'
    ? (init.headers as any).getSetCookie()
    : [init.headers.get('set-cookie') || ''];
  const cookie = cookies
    .filter(Boolean)
    .map((value: string) => value.split(';')[0])
    .join('; ');
  const path =
    `/otn/leftTicket/queryG?leftTicketDTO.train_date=${encodeURIComponent(date)}` +
    `&leftTicketDTO.from_station=${encodeURIComponent(fromCode)}` +
    `&leftTicketDTO.to_station=${encodeURIComponent(toCode)}` +
    `&purpose_codes=ADULT`;
  const body = await fetch12306(path, cookie);
  const result = Array.isArray(body?.data?.result) ? body.data.result : [];
  const stationMap = body?.data?.map || {};
  const trains = result.map((row: string) => {
    const fields = String(row).split('|');
    return {
      train_no: seatValue(fields, 2),
      train_code: seatValue(fields, 3),
      from_station: stationMap[seatValue(fields, 6)] || from,
      to_station: stationMap[seatValue(fields, 7)] || to,
      depart_time: seatValue(fields, 8),
      arrive_time: seatValue(fields, 9),
      duration: seatValue(fields, 10),
      can_buy: seatValue(fields, 11) !== 'N',
      seats: parseSeats(fields),
    };
  });
  return {
    source: '12306',
    from,
    to,
    from_code: fromCode,
    to_code: toCode,
    date,
    queried_at: new Date().toISOString(),
    trains,
  };
}

travelRouter.get('/rail/query', async (req: Request, res: Response) => {
  const from = String(req.query.from || '').trim();
  const to = String(req.query.to || '').trim();
  const date = String(req.query.date || '').trim();
  if (!from || !to || !date) {
    return fail(res, 400, 'INVALID_QUERY', 'from, to and date (YYYY-MM-DD) are required.');
  }
  try {
    const data = await queryTickets(from, to, date);
    return res.json({ success: true, data });
  } catch (error: any) {
    return fail(res, 502, 'RAIL_QUERY_UNAVAILABLE', error?.message || '12306 query failed');
  }
});

travelRouter.post('/rail/book', (_req: Request, res: Response) => {
  return fail(
    res,
    409,
    'ACCOUNT_AUTHORIZATION_REQUIRED',
    '12306 ticket purchase requires the traveller’s own authenticated 12306 session, real-name passenger confirmation and a human approval step. Live remaining-seat search is available; automatic purchase is not enabled.',
  );
});
