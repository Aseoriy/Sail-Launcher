import test from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../src/index.js';
import { deviceStamp } from '../src/validation.js';

const USER = '11111111-1111-4111-8111-111111111111';
const RESERVATION = '44444444-4444-4444-8444-444444444444';
const ARTIFACT = '22222222-2222-4222-8222-222222222222';
const SHA = 'ab'.repeat(32);
const DEVICE_KEY = 'c0ffee'.padEnd(32, '0');

const env = (bucket = {}) => ({
  SUPABASE_URL: 'https://example.supabase.co',
  SUPABASE_PUBLISHABLE_KEY: 'publishable',
  SUPABASE_SERVICE_ROLE_KEY: 'service',
  ALLOWED_ORIGINS: '',
  ACCOUNT_BUCKET: {
    head: async () => ({ size: 10, etag: 'etag', checksums: { sha256: new Uint8Array(32).fill(0xab) } }),
    delete: async () => {},
    ...bucket
  }
});

// A fake Supabase: records every request and lets a test decide how PATCH and select behave.
function fakeSupabase({ patch = () => Response.json(null, { status: 204 }), versions = null } = {}) {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    const target = String(url);
    calls.push({ url: target, method: options.method || 'GET', body: options.body ? JSON.parse(options.body) : undefined });
    if (target.includes('/auth/v1/user')) return Response.json({ id: USER });
    if (target.includes('/rest/v1/storage_upload_reservations?')) {
      return Response.json([{ object_key: `account/${USER}/save one.zip`, size_bytes: 10, sha256: SHA, content_type: 'application/zip', status: 'pending' }]);
    }
    if (target.includes('/rest/v1/rpc/commit_sail_account_upload')) return Response.json([{ artifact_id: ARTIFACT, revision: 3, delete_keys: [] }]);
    if (target.includes('/rest/v1/sync_artifact_objects') && options.method === 'PATCH') return patch();
    if (target.includes('/rest/v1/sync_artifact_objects?') && versions) return versions(target);
    throw new Error(`Unexpected fetch: ${target}`);
  };
  return { calls, restore: () => { globalThis.fetch = originalFetch; } };
}

const complete = body => handle(new Request(`https://storage-api.sailhub.fyi/v1/account-storage/uploads/${RESERVATION}/complete`, {
  method: 'POST',
  headers: { Authorization: 'Bearer session', 'Content-Type': 'application/json' },
  body: JSON.stringify(body)
}), env());

test('the device stamp accepts only a 32-hex key and a clean, short name', () => {
  assert.equal(deviceStamp(undefined), null);
  assert.equal(deviceStamp({ key: 'not-a-key', name: 'PC' }), null);
  assert.equal(deviceStamp({ key: DEVICE_KEY.toUpperCase(), name: 'PC' }), null);
  assert.deepEqual(deviceStamp({ key: DEVICE_KEY, name: '  Desk\u0007top  ' }), { device_key: DEVICE_KEY, device_name: 'Desktop' });
  assert.equal(deviceStamp({ key: DEVICE_KEY, name: 'x'.repeat(200) }).device_name.length, 64);
  assert.equal(deviceStamp({ key: DEVICE_KEY, name: '' }).device_name, 'Sail device');
});

test('a finished upload records which device made it, on that user\'s object only', async () => {
  const supabase = fakeSupabase();
  try {
    const response = await complete({ sha256: SHA, device: { key: DEVICE_KEY, name: 'Living room PC' } });
    assert.equal(response.status, 200);
    const patch = supabase.calls.find(call => call.method === 'PATCH');
    assert.ok(patch, 'stamps the version');
    assert.match(patch.url, new RegExp(`user_id=eq\\.${USER}&object_key=eq\\.account%2F${USER}%2Fsave%20one\\.zip$`));
    assert.deepEqual(patch.body, { device_key: DEVICE_KEY, device_name: 'Living room PC' });
  } finally { supabase.restore(); }
});

test('an upload still succeeds when the device columns are missing or the stamp fails', async () => {
  const supabase = fakeSupabase({ patch: () => Response.json({ message: 'column "device_key" does not exist' }, { status: 400 }) });
  try {
    const response = await complete({ sha256: SHA, device: { key: DEVICE_KEY, name: 'PC' } });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).revision, 3);
  } finally { supabase.restore(); }
});

test('an older launcher that sends no device is not stamped', async () => {
  const supabase = fakeSupabase();
  try {
    assert.equal((await complete({ sha256: SHA })).status, 200);
    assert.equal(supabase.calls.some(call => call.method === 'PATCH'), false);
  } finally { supabase.restore(); }
});

test('version lists carry the device name, and fall back cleanly before the migration', async () => {
  const listVersions = () => handle(new Request(`https://storage-api.sailhub.fyi/v1/account-storage/artifacts/${ARTIFACT}/versions`, {
    headers: { Authorization: 'Bearer session' }
  }), env());
  let supabase = fakeSupabase({ versions: url => Response.json([{ revision: 2, device_name: url.includes('device_name') ? 'Laptop' : undefined }]) });
  try {
    const rows = await (await listVersions()).json();
    assert.equal(rows[0].device_name, 'Laptop');
  } finally { supabase.restore(); }

  supabase = fakeSupabase({ versions: url => url.includes('device_name')
    ? Response.json({ message: 'column sync_artifact_objects.device_name does not exist' }, { status: 400 })
    : Response.json([{ revision: 2 }]) });
  try {
    const response = await listVersions();
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), [{ revision: 2 }]);
    assert.equal(supabase.calls.filter(call => call.url.includes('sync_artifact_objects?')).length, 2, 'retried without the column');
  } finally { supabase.restore(); }
});
