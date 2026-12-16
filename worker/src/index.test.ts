import { describe, it, expect, vi } from 'vitest';
import worker, { type WorkerEnv } from './index';

interface StoredEntry {
  key: string;
  body: string;
  size: number;
  uploaded: Date;
  httpMetadata?: R2HTTPMetadata;
  customMetadata?: Record<string, string>;
}

class MockR2Bucket {
  private readonly store = new Map<string, StoredEntry>();
  public readonly listCalls: Array<Record<string, unknown>> = [];
  public pageSize = 100;

  seed(entry: {
    key: string;
    body: string;
    uploaded: Date;
    customMetadata?: Record<string, string>;
    httpMetadata?: R2HTTPMetadata;
  }): void {
    const size = new TextEncoder().encode(entry.body).byteLength;
    this.store.set(entry.key, {
      key: entry.key,
      body: entry.body,
      size,
      uploaded: entry.uploaded,
      customMetadata: entry.customMetadata,
      httpMetadata: entry.httpMetadata,
    });
  }

  has(key: string): boolean {
    return this.store.has(key);
  }

  getEntry(key: string): StoredEntry | undefined {
    return this.store.get(key);
  }

  private toR2Object(entry: StoredEntry): R2Object {
    return {
      key: entry.key,
      version: 'v1',
      size: entry.size,
      etag: `"etag-${entry.key}"`,
      httpEtag: `"etag-${entry.key}"`,
      checksums: { toJSON: () => ({}) },
      uploaded: entry.uploaded,
      httpMetadata: entry.httpMetadata,
      customMetadata: entry.customMetadata,
      storageClass: 'Standard',
      writeHttpMetadata: () => {},
    };
  }

  async head(key: string): Promise<R2Object | null> {
    const entry = this.store.get(key);
    return entry ? this.toR2Object(entry) : null;
  }

  async get(key: string): Promise<R2ObjectBody | null> {
    const entry = this.store.get(key);
    if (!entry) return null;
    const base = this.toR2Object(entry);
    const bytes = new TextEncoder().encode(entry.body);
    return {
      ...base,
      writeHttpMetadata: () => {},
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(bytes);
          controller.close();
        },
      }),
      bodyUsed: false,
      arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      bytes: async () => bytes,
      text: async () => entry.body,
      json: async <T>() => JSON.parse(entry.body) as T,
      blob: async () => new Blob([bytes]),
    };
  }

  async put(
    key: string,
    value: ReadableStream | ArrayBuffer | ArrayBufferView | string | null | Blob,
    options?: R2PutOptions,
  ): Promise<R2Object> {
    let body = '';
    if (typeof value === 'string') {
      body = value;
    } else if (value instanceof ArrayBuffer) {
      body = new TextDecoder().decode(value);
    } else if (ArrayBuffer.isView(value)) {
      body = new TextDecoder().decode(value);
    } else if (value instanceof Blob) {
      body = await value.text();
    } else if (value !== null) {
      body = await new Response(value).text();
    }

    const size = new TextEncoder().encode(body).byteLength;
    const httpMetadata =
      options?.httpMetadata instanceof Headers
        ? { contentType: options.httpMetadata.get('content-type') ?? undefined }
        : options?.httpMetadata;

    const entry: StoredEntry = {
      key,
      body,
      size,
      uploaded: new Date('2026-12-16T03:00:00.000Z'),
      httpMetadata,
      customMetadata: options?.customMetadata,
    };
    this.store.set(key, entry);
    return this.toR2Object(entry);
  }

  async delete(keys: string | string[]): Promise<void> {
    const list = Array.isArray(keys) ? keys : [keys];
    for (const key of list) {
      this.store.delete(key);
    }
  }

  async list(options?: R2ListOptions & { include?: string[] }): Promise<R2Objects> {
    this.listCalls.push({ ...(options ?? {}) });
    const prefix = options?.prefix ?? '';
    const offset = options?.cursor ? Number(options.cursor) : 0;
    const requestedLimit = options?.limit ?? 100;
    const effectiveLimit = Math.min(requestedLimit, this.pageSize);

    const matching = Array.from(this.store.values())
      .filter((entry) => entry.key.startsWith(prefix))
      .sort((a, b) => a.key.localeCompare(b.key));

    const slice = matching.slice(offset, offset + effectiveLimit);
    const nextOffset = offset + slice.length;
    const truncated = nextOffset < matching.length;
    const includeCustom = options?.include?.includes('customMetadata') ?? false;

    const objects = slice.map((entry) =>
      this.toR2Object({
        ...entry,
        customMetadata: includeCustom ? entry.customMetadata : undefined,
      }),
    );

    if (truncated) {
      return {
        objects,
        delimitedPrefixes: [],
        truncated: true,
        cursor: String(nextOffset),
      };
    }

    return {
      objects,
      delimitedPrefixes: [],
      truncated: false,
    };
  }

  createMultipartUpload(): Promise<R2MultipartUpload> {
    throw new Error('Not implemented');
  }

  resumeMultipartUpload(): R2MultipartUpload {
    throw new Error('Not implemented');
  }
}

function createEnv(overrides: Partial<WorkerEnv> = {}): { env: WorkerEnv; bucket: MockR2Bucket } {
  const bucket = new MockR2Bucket();
  const env: WorkerEnv = {
    GPA_BUCKET: bucket as unknown as R2Bucket,
    SYNC_TOKEN: 'super-secret-sync-token',
    ALLOWED_ORIGIN: '*',
    ...overrides,
  };
  return { env, bucket };
}

function authHeaders(token = 'super-secret-sync-token', extra: Record<string, string> = {}): HeadersInit {
  return {
    Authorization: `Bearer ${token}`,
    ...extra,
  };
}

describe('Cloudflare Worker R2 Bridge', () => {
  describe('CORS and OPTIONS preflight', () => {
    it('returns 204 for OPTIONS without Authorization and before token validation', async () => {
      const { env } = createEnv({ SYNC_TOKEN: undefined });
      const req = new Request('https://worker.test/api/objects/item?key=profiles/hien.json', {
        method: 'OPTIONS',
      });

      const res = await worker.fetch(req, env);

      expect(res.status).toBe(204);
      expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');
      expect(res.headers.get('Access-Control-Allow-Methods')).toBe('GET, PUT, DELETE, OPTIONS');
      expect(res.headers.get('Access-Control-Allow-Headers')).toBe('Content-Type, Authorization');
      expect(res.headers.get('Access-Control-Max-Age')).toBe('86400');
      expect(res.headers.get('Vary')).toBeNull();
    });

    it('sets trimmed ALLOWED_ORIGIN and Vary: Origin when not wildcard', async () => {
      const { env } = createEnv({ ALLOWED_ORIGIN: '  https://gpa.example.com  ' });
      const req = new Request('https://worker.test/api/objects', {
        method: 'OPTIONS',
      });

      const res = await worker.fetch(req, env);

      expect(res.status).toBe(204);
      expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://gpa.example.com');
      expect(res.headers.get('Vary')).toBe('Origin');
    });

    it('falls back to * without Vary when ALLOWED_ORIGIN is blank whitespace', async () => {
      const { env } = createEnv({ ALLOWED_ORIGIN: '   ' });
      const req = new Request('https://worker.test/api/objects', {
        method: 'OPTIONS',
      });

      const res = await worker.fetch(req, env);

      expect(res.status).toBe(204);
      expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');
      expect(res.headers.get('Vary')).toBeNull();
    });
  });

  describe('Authentication', () => {
    it('returns 500 with CORS headers when SYNC_TOKEN is missing or blank', async () => {
      for (const badToken of [undefined, '', '   ']) {
        const { env } = createEnv({ SYNC_TOKEN: badToken, ALLOWED_ORIGIN: 'https://gpa.example.com' });
        const req = new Request('https://worker.test/api/objects', {
          headers: authHeaders('anything'),
        });

        const res = await worker.fetch(req, env);
        const body = (await res.json()) as { ok: boolean; error: string };

        expect(res.status).toBe(500);
        expect(body.ok).toBe(false);
        expect(body.error).toBeTruthy();
        expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://gpa.example.com');
        expect(res.headers.get('Vary')).toBe('Origin');
      }
    });

    it('returns 401 with CORS headers when Authorization is missing, malformed, or wrong', async () => {
      const { env } = createEnv({ ALLOWED_ORIGIN: 'https://gpa.example.com' });
      const badHeaders: HeadersInit[] = [
        {},
        { Authorization: 'Basic abcdef' },
        { Authorization: 'Bearer ' },
        { Authorization: 'Bearer wrong-token' },
        { Authorization: 'Bearer super-secret-sync-tokeN' },
      ];

      for (const headers of badHeaders) {
        const req = new Request('https://worker.test/api/objects', { headers });
        const res = await worker.fetch(req, env);
        const body = (await res.json()) as { ok: boolean; error: string };

        expect(res.status).toBe(401);
        expect(body.ok).toBe(false);
        expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://gpa.example.com');
        expect(res.headers.get('Vary')).toBe('Origin');
      }
    });
  });

  describe('Key and prefix validation', () => {
    it('rejects invalid object keys with 400 and CORS headers', async () => {
      const { env } = createEnv();
      const invalidKeys = [
        '../a.json',
        'a/../b.json',
        'a..b.json',
        '/a.json',
        'a\\b.json',
        'a//b.json',
        'notes.txt',
        '.json',
        `${'a'.repeat(196)}.json`,
        '',
      ];

      for (const key of invalidKeys) {
        const url = `https://worker.test/api/objects/item?key=${encodeURIComponent(key)}`;
        for (const method of ['GET', 'PUT', 'DELETE'] as const) {
          const res = await worker.fetch(
            new Request(url, {
              method,
              headers: authHeaders(),
              ...(method === 'PUT'
                ? { body: JSON.stringify({ schemaVersion: 1, kind: 'profile', profile: {} }) }
                : {}),
            }),
            env,
          );
          const body = (await res.json()) as { ok: boolean };

          expect(res.status, `expected 400 for ${method} key "${key}"`).toBe(400);
          expect(body.ok).toBe(false);
          expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');
        }
      }

      const maxKey = `${'a'.repeat(195)}.json`;
      expect(maxKey).toHaveLength(200);
      const maxKeyRes = await worker.fetch(
        new Request(`https://worker.test/api/objects/item?key=${maxKey}`, {
          method: 'PUT',
          headers: authHeaders(),
          body: JSON.stringify({ schemaVersion: 1, kind: 'profile', profile: {} }),
        }),
        env,
      );
      expect(maxKeyRes.status).toBe(200);

      const missingKeyRes = await worker.fetch(
        new Request('https://worker.test/api/objects/item', { headers: authHeaders() }),
        env,
      );
      expect(missingKeyRes.status).toBe(400);
    });

    it('rejects unsafe prefix values on GET /api/objects with 400', async () => {
      const { env } = createEnv();
      const invalidPrefixes = ['../', 'profiles/../secret', '/profiles/', 'profiles\\a', 'profiles//a', 'a..b'];

      for (const prefix of invalidPrefixes) {
        const url = `https://worker.test/api/objects?prefix=${encodeURIComponent(prefix)}`;
        const res = await worker.fetch(new Request(url, { headers: authHeaders() }), env);

        expect(res.status, `expected 400 for prefix "${prefix}"`).toBe(400);
        expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');
      }
    });
  });

  describe('PUT /api/objects/item', () => {
    it('rejects bodies larger than 2MB via Content-Length or actual UTF-8 byte length with 413', async () => {
      const { env } = createEnv();

      const headerLargeReq = new Request('https://worker.test/api/objects/item?key=profiles/big.json', {
        method: 'PUT',
        headers: authHeaders('super-secret-sync-token', {
          'Content-Type': 'application/json',
          'Content-Length': String(2 * 1024 * 1024 + 1),
        }),
        body: JSON.stringify({ schemaVersion: 1, kind: 'profile', profile: {} }),
      });
      const headerLargeRes = await worker.fetch(headerLargeReq, env);
      expect(headerLargeRes.status).toBe(413);
      expect(headerLargeRes.headers.get('Access-Control-Allow-Origin')).toBe('*');

      // Multi-byte UTF-8 characters: string length < 2MB, UTF-8 byte length > 2MB
      const utf8Payload = JSON.stringify({
        schemaVersion: 1,
        kind: 'profile',
        profile: { note: 'ắ'.repeat(750_000) },
      });
      expect(utf8Payload.length).toBeLessThan(2 * 1024 * 1024);
      expect(new TextEncoder().encode(utf8Payload).byteLength).toBeGreaterThan(2 * 1024 * 1024);

      const utf8LargeReq = new Request('https://worker.test/api/objects/item?key=profiles/utf8big.json', {
        method: 'PUT',
        headers: authHeaders('super-secret-sync-token', { 'Content-Type': 'application/json' }),
        body: utf8Payload,
      });
      const utf8LargeRes = await worker.fetch(utf8LargeReq, env);
      expect(utf8LargeRes.status).toBe(413);

      const prefix = '{"schemaVersion":1,"kind":"profile","profile":{"note":"';
      const suffix = '"}}';
      const exactFillLength = 2 * 1024 * 1024 - prefix.length - suffix.length;
      const exactLimitPayload = `${prefix}${'a'.repeat(exactFillLength)}${suffix}`;
      expect(new TextEncoder().encode(exactLimitPayload).byteLength).toBe(2 * 1024 * 1024);

      const exactLimitRes = await worker.fetch(
        new Request('https://worker.test/api/objects/item?key=profiles/exact-2mb.json', {
          method: 'PUT',
          headers: authHeaders('super-secret-sync-token', {
            'Content-Type': 'application/json',
            'Content-Length': String(2 * 1024 * 1024),
          }),
          body: exactLimitPayload,
        }),
        env,
      );
      expect(exactLimitRes.status).toBe(200);
    });

    it('rejects non-JSON, non-plain-object, missing/wrong schemaVersion, and invalid envelope shapes with 400', async () => {
      const { env } = createEnv();
      const badPayloads = [
        '{not-json',
        '[]',
        'null',
        '"string"',
        JSON.stringify({ kind: 'profile', profile: {} }),
        JSON.stringify({ schemaVersion: 2, kind: 'profile', profile: {} }),
        JSON.stringify({ schemaVersion: 1, kind: 'profile' }),
        JSON.stringify({ schemaVersion: 1, kind: 'profile', profile: [] }),
        JSON.stringify({ schemaVersion: 1, kind: 'workspace', workspace: 'nope' }),
        JSON.stringify({ schemaVersion: 1, kind: 'bogus', profiles: [] }),
        JSON.stringify({ schemaVersion: 1, kind: 'profile', profiles: [] }),
        JSON.stringify({ schemaVersion: 1, unknown: true }),
      ];

      for (const payload of badPayloads) {
        const req = new Request('https://worker.test/api/objects/item?key=profiles/hien.json', {
          method: 'PUT',
          headers: authHeaders('super-secret-sync-token', { 'Content-Type': 'application/json' }),
          body: payload,
        });
        const res = await worker.fetch(req, env);
        expect(res.status, `expected 400 for payload ${payload}`).toBe(400);
        expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');
      }
    });

    it('stores valid profile and workspace documents with customMetadata.kind and returns metadata', async () => {
      const { env, bucket } = createEnv();

      const profileBody = JSON.stringify({
        schemaVersion: 1,
        kind: 'profile',
        profile: { name: 'Nguyễn Hiền', gpa: 3.85 },
      });
      const profileRes = await worker.fetch(
        new Request('https://worker.test/api/objects/item?key=profiles/hien.json', {
          method: 'PUT',
          headers: authHeaders('super-secret-sync-token', { 'Content-Type': 'application/json' }),
          body: profileBody,
        }),
        env,
      );
      const profileJson = (await profileRes.json()) as {
        ok: boolean;
        key: string;
        size: number;
        uploaded: string;
        kind: string;
      };

      expect(profileRes.status).toBe(200);
      expect(profileJson).toMatchObject({
        ok: true,
        key: 'profiles/hien.json',
        size: new TextEncoder().encode(profileBody).byteLength,
        kind: 'profile',
      });
      expect(typeof profileJson.uploaded).toBe('string');
      expect(bucket.getEntry('profiles/hien.json')?.customMetadata).toEqual({ kind: 'profile' });
      expect(bucket.getEntry('profiles/hien.json')?.httpMetadata?.contentType).toBe(
        'application/json; charset=utf-8',
      );

      const workspaceBody = JSON.stringify({
        schemaVersion: 1,
        kind: 'workspace',
        workspace: { activeProfileId: 'p1', profiles: [] },
      });
      const workspaceRes = await worker.fetch(
        new Request('https://worker.test/api/objects/item?key=workspaces/main.json', {
          method: 'PUT',
          headers: authHeaders(),
          body: workspaceBody,
        }),
        env,
      );
      expect(workspaceRes.status).toBe(200);
      expect((await workspaceRes.json()) as { kind: string }).toMatchObject({ ok: true, kind: 'workspace' });
      expect(bucket.getEntry('workspaces/main.json')?.customMetadata).toEqual({ kind: 'workspace' });

      const legacyWorkspaceBody = JSON.stringify({
        schemaVersion: 1,
        profiles: [{ id: 'p1' }],
      });
      const legacyWorkspaceRes = await worker.fetch(
        new Request('https://worker.test/api/objects/item?key=workspaces/legacy.json', {
          method: 'PUT',
          headers: authHeaders(),
          body: legacyWorkspaceBody,
        }),
        env,
      );
      expect(legacyWorkspaceRes.status).toBe(200);
      expect(bucket.getEntry('workspaces/legacy.json')?.customMetadata).toEqual({ kind: 'workspace' });
    });
  });

  describe('GET /api/objects', () => {
    it('lists .json objects sorted newest first, paginates truncated cursors up to 500 keys, and maps kind', async () => {
      const { env, bucket } = createEnv();
      bucket.pageSize = 2;

      bucket.seed({
        key: 'profiles/old.json',
        body: '{}',
        uploaded: new Date('2026-12-01T00:00:00.000Z'),
        customMetadata: { kind: 'profile' },
      });
      bucket.seed({
        key: 'profiles/newest.json',
        body: '{}',
        uploaded: new Date('2026-12-15T12:00:00.000Z'),
        customMetadata: { kind: 'workspace' },
      });
      bucket.seed({
        key: 'profiles/unknown-kind.json',
        body: '{}',
        uploaded: new Date('2026-12-10T00:00:00.000Z'),
        customMetadata: { kind: 'other' },
      });
      bucket.seed({
        key: 'profiles/readme.txt',
        body: 'ignore',
        uploaded: new Date('2026-12-16T00:00:00.000Z'),
        customMetadata: { kind: 'profile' },
      });
      bucket.seed({
        key: 'workspaces/other.json',
        body: '{}',
        uploaded: new Date('2026-12-16T01:00:00.000Z'),
        customMetadata: { kind: 'workspace' },
      });

      const res = await worker.fetch(
        new Request('https://worker.test/api/objects?prefix=profiles/', {
          headers: authHeaders(),
        }),
        env,
      );
      const data = (await res.json()) as {
        ok: boolean;
        objects: Array<{ key: string; size: number; uploaded: string; kind: string | null }>;
      };

      expect(res.status).toBe(200);
      expect(data.ok).toBe(true);
      expect(data.objects.map((o) => o.key)).toEqual([
        'profiles/newest.json',
        'profiles/unknown-kind.json',
        'profiles/old.json',
      ]);
      expect(data.objects[0]).toEqual({
        key: 'profiles/newest.json',
        size: 2,
        uploaded: '2026-12-15T12:00:00.000Z',
        kind: 'workspace',
      });
      expect(data.objects[1].kind).toBeNull();
      expect(bucket.listCalls[0]).toMatchObject({
        prefix: 'profiles/',
        limit: 100,
        include: ['customMetadata'],
      });
      expect(bucket.listCalls.length).toBeGreaterThan(1);
    });

    it('caps listing at 500 keys across paginated results', async () => {
      const { env, bucket } = createEnv();
      bucket.pageSize = 100;
      for (let i = 0; i < 550; i += 1) {
        bucket.seed({
          key: `profiles/p-${String(i).padStart(4, '0')}.json`,
          body: '{}',
          uploaded: new Date(1_700_000_000_000 + i * 1000),
          customMetadata: { kind: 'profile' },
        });
      }

      const res = await worker.fetch(
        new Request('https://worker.test/api/objects', { headers: authHeaders() }),
        env,
      );
      const data = (await res.json()) as { ok: boolean; objects: Array<{ key: string }> };

      expect(res.status).toBe(200);
      expect(data.objects).toHaveLength(500);
      expect(bucket.listCalls.length).toBe(5);
    });
  });

  describe('GET and DELETE /api/objects/item', () => {
    it('gets an existing object, returns 404 when absent, and deletes an object', async () => {
      const { env, bucket } = createEnv();
      const rawJson = '{"schemaVersion":1,"kind":"profile","profile":{"name":"Hien"}}';
      bucket.seed({
        key: 'profiles/hien.json',
        body: rawJson,
        uploaded: new Date('2026-12-15T00:00:00.000Z'),
        customMetadata: { kind: 'profile' },
      });

      const getRes = await worker.fetch(
        new Request('https://worker.test/api/objects/item?key=profiles/hien.json', {
          headers: authHeaders(),
        }),
        env,
      );
      expect(getRes.status).toBe(200);
      expect(getRes.headers.get('Content-Type')).toBe('application/json; charset=utf-8');
      expect(getRes.headers.get('Access-Control-Allow-Origin')).toBe('*');
      expect(await getRes.text()).toBe(rawJson);

      const missingRes = await worker.fetch(
        new Request('https://worker.test/api/objects/item?key=profiles/missing.json', {
          headers: authHeaders(),
        }),
        env,
      );
      expect(missingRes.status).toBe(404);
      expect(missingRes.headers.get('Access-Control-Allow-Origin')).toBe('*');

      const delRes = await worker.fetch(
        new Request('https://worker.test/api/objects/item?key=profiles/hien.json', {
          method: 'DELETE',
          headers: authHeaders(),
        }),
        env,
      );
      expect(delRes.status).toBe(200);
      expect(await delRes.json()).toEqual({ ok: true, key: 'profiles/hien.json' });
      expect(bucket.has('profiles/hien.json')).toBe(false);
    });
  });

  describe('Routing errors', () => {
    it('returns 404 JSON for unmatched routes and 405 JSON for wrong methods on known routes', async () => {
      const { env } = createEnv();

      const notFoundRes = await worker.fetch(
        new Request('https://worker.test/api/other', { headers: authHeaders() }),
        env,
      );
      expect(notFoundRes.status).toBe(404);
      expect(notFoundRes.headers.get('Access-Control-Allow-Origin')).toBe('*');
      expect((await notFoundRes.json()) as { ok: boolean }).toMatchObject({ ok: false });

      const wrongListMethod = await worker.fetch(
        new Request('https://worker.test/api/objects', { method: 'POST', headers: authHeaders() }),
        env,
      );
      expect(wrongListMethod.status).toBe(405);
      expect(wrongListMethod.headers.get('Access-Control-Allow-Origin')).toBe('*');
      expect((await wrongListMethod.json()) as { ok: boolean }).toMatchObject({ ok: false });

      const wrongItemMethod = await worker.fetch(
        new Request('https://worker.test/api/objects/item?key=a.json', {
          method: 'POST',
          headers: authHeaders(),
        }),
        env,
      );
      expect(wrongItemMethod.status).toBe(405);
      expect(wrongItemMethod.headers.get('Access-Control-Allow-Origin')).toBe('*');
    });

    it('attaches CORS headers on unexpected 500 errors from R2Bucket', async () => {
      const { env, bucket } = createEnv({ ALLOWED_ORIGIN: 'https://gpa.example.com' });
      vi.spyOn(bucket, 'get').mockRejectedValueOnce(new Error('R2 temporary failure'));

      const res = await worker.fetch(
        new Request('https://worker.test/api/objects/item?key=profiles/hien.json', {
          headers: authHeaders(),
        }),
        env,
      );

      expect(res.status).toBe(500);
      expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://gpa.example.com');
      expect(res.headers.get('Vary')).toBe('Origin');
      expect((await res.json()) as { ok: boolean; error: string }).toEqual({
        ok: false,
        error: 'R2 temporary failure',
      });
    });
  });
});
