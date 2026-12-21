import http from 'k6/http';
import { check, sleep } from 'k6';

export const options = {
  stages: [
    { duration: '15s', target: 10 },
    { duration: '30s', target: 25 },
    { duration: '15s', target: 0 },
  ],
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<250'],
  },
};

const BASE_URL = __ENV.BASE_URL || 'http://localhost:3000';

function uniqueKey(prefix) {
  return `${prefix}-${__VU}-${__ITER}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function setup() {
  const headers = { 'Content-Type': 'application/json' };

  const aliceRes = http.post(
    `${BASE_URL}/v1/accounts`,
    JSON.stringify({ owner_id: 'k6-alice', name: 'K6 Alice USD', currency: 'USD' }),
    { headers: { ...headers, 'Idempotency-Key': uniqueKey('setup-alice') } },
  );
  const bobRes = http.post(
    `${BASE_URL}/v1/accounts`,
    JSON.stringify({ owner_id: 'k6-bob', name: 'K6 Bob USD', currency: 'USD' }),
    { headers: { ...headers, 'Idempotency-Key': uniqueKey('setup-bob') } },
  );
  const karimRes = http.post(
    `${BASE_URL}/v1/accounts`,
    JSON.stringify({ owner_id: 'k6-karim', name: 'K6 Karim BDT', currency: 'BDT' }),
    { headers: { ...headers, 'Idempotency-Key': uniqueKey('setup-karim') } },
  );

  const aliceId = aliceRes.json('id');
  const bobId = bobRes.json('id');
  const karimId = karimRes.json('id');

  // Seed Alice & Bob with $1,000,000.00 each
  http.post(
    `${BASE_URL}/v1/wallets/fund`,
    JSON.stringify({ account_id: aliceId, currency: 'USD', amount_minor: '100000000' }),
    { headers: { ...headers, 'Idempotency-Key': uniqueKey('setup-fund-alice') } },
  );
  http.post(
    `${BASE_URL}/v1/wallets/fund`,
    JSON.stringify({ account_id: bobId, currency: 'USD', amount_minor: '100000000' }),
    { headers: { ...headers, 'Idempotency-Key': uniqueKey('setup-fund-bob') } },
  );

  return { aliceId, bobId, karimId };
}

export default function (data) {
  const headers = { 'Content-Type': 'application/json' };
  const roll = Math.random();

  if (roll < 0.5) {
    // 50% CQRS balance reads
    const res = http.get(`${BASE_URL}/v1/accounts/${data.aliceId}/balance`);
    check(res, { 'balance 200': (r) => r.status === 200 });
  } else if (roll < 0.85) {
    // 35% P2P transfers
    const res = http.post(
      `${BASE_URL}/v1/transfers`,
      JSON.stringify({
        source_account_id: data.aliceId,
        destination_account_id: data.bobId,
        currency: 'USD',
        amount_minor: '100',
        description: 'k6 p2p transfer',
      }),
      { headers: { ...headers, 'Idempotency-Key': uniqueKey('p2p') } },
    );
    check(res, { 'p2p 201': (r) => r.status === 201 });
  } else {
    // 15% FX quote + FX cross-currency transfer
    const quoteRes = http.post(
      `${BASE_URL}/v1/fx/quotes`,
      JSON.stringify({
        base_currency: 'USD',
        quote_currency: 'BDT',
        source_amount_minor: '500',
      }),
      { headers },
    );
    check(quoteRes, { 'quote 201': (r) => r.status === 201 });
    const quoteId = quoteRes.json('id');

    const fxRes = http.post(
      `${BASE_URL}/v1/transfers/fx`,
      JSON.stringify({
        source_account_id: data.aliceId,
        destination_account_id: data.karimId,
        fx_quote_id: quoteId,
        description: 'k6 fx transfer',
      }),
      { headers: { ...headers, 'Idempotency-Key': uniqueKey('fx') } },
    );
    check(fxRes, { 'fx 201': (r) => r.status === 201 });
  }

  sleep(0.05);
}
