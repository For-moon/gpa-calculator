import { describe, expect, it, vi } from 'vitest';
import { createDefaultProfile, createSampleSemesters } from '../engine/presets';
import type { AppWorkspace } from '../engine/types';
import { exportProfileJson, exportWorkspaceJson } from '../engine/validation';
import { isR2Configured, normalizeWorkerUrl, type R2Config } from '../r2.config';
import { createR2Client, R2ClientError } from './r2Client';

const VALID_CONFIG: R2Config = {
  workerUrl: 'https://my-gpa-worker.workers.dev///',
  syncToken: '  super-secret-token-123  ',
};

function makeValidProfileJson(): string {
  const profile = createDefaultProfile('Sinh viên R2');
  profile.semesters = createSampleSemesters();
  return exportProfileJson(profile);
}

function makeValidWorkspaceJson(): string {
  const profile = createDefaultProfile('Sinh viên Workspace');
  profile.semesters = createSampleSemesters();
  const workspace: AppWorkspace = {
    schemaVersion: 1,
    activeProfileId: profile.id,
    profiles: [profile],
  };
  return exportWorkspaceJson(workspace);
}

describe('r2.config', () => {
  it('normalizeWorkerUrl trims whitespace and strips trailing slashes for http(s) URLs', () => {
    expect(normalizeWorkerUrl('  https://my-worker.workers.dev/  ')).toBe(
      'https://my-worker.workers.dev',
    );
    expect(normalizeWorkerUrl('https://my-worker.workers.dev///')).toBe(
      'https://my-worker.workers.dev',
    );
    expect(normalizeWorkerUrl('http://localhost:8787/')).toBe('http://localhost:8787');
    expect(normalizeWorkerUrl('https://my-worker.workers.dev/api/')).toBe(
      'https://my-worker.workers.dev/api',
    );
  });

  it('normalizeWorkerUrl returns empty string for empty, malformed, or non-http(s) URLs', () => {
    expect(normalizeWorkerUrl('')).toBe('');
    expect(normalizeWorkerUrl('   ')).toBe('');
    expect(normalizeWorkerUrl('not a valid url')).toBe('');
    expect(normalizeWorkerUrl('javascript:alert(1)')).toBe('');
    expect(normalizeWorkerUrl('ftp://my-worker.workers.dev')).toBe('');
    expect(normalizeWorkerUrl('data:text/plain,hello')).toBe('');
  });

  it('isR2Configured rejects placeholders, empty values, and non-http(s) URLs', () => {
    expect(
      isR2Configured({
        workerUrl: 'https://YOUR-WORKER.workers.dev',
        syncToken: 'real-token',
      }),
    ).toBe(false);
    expect(
      isR2Configured({
        workerUrl: 'https://your-worker.workers.dev',
        syncToken: 'real-token',
      }),
    ).toBe(false);
    expect(
      isR2Configured({
        workerUrl: 'https://example.com',
        syncToken: 'real-token',
      }),
    ).toBe(false);
    expect(
      isR2Configured({
        workerUrl: 'https://my-worker.workers.dev',
        syncToken: 'YOUR_SECRET_SYNC_TOKEN',
      }),
    ).toBe(false);
    expect(
      isR2Configured({
        workerUrl: '',
        syncToken: 'real-token',
      }),
    ).toBe(false);
    expect(
      isR2Configured({
        workerUrl: 'https://my-worker.workers.dev',
        syncToken: '   ',
      }),
    ).toBe(false);
    expect(
      isR2Configured({
        workerUrl: 'javascript:alert(1)',
        syncToken: 'real-token',
      }),
    ).toBe(false);
  });

  it('isR2Configured accepts valid http(s) URL and non-placeholder token', () => {
    expect(isR2Configured(VALID_CONFIG)).toBe(true);
    expect(
      isR2Configured({
        workerUrl: 'http://127.0.0.1:8787',
        syncToken: 'dev-token',
      }),
    ).toBe(true);
  });
});

describe('createR2Client', () => {
  it('rejects immediately with Vietnamese R2ClientError when R2 is not configured', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const client = createR2Client(
      {
        workerUrl: 'https://YOUR-WORKER.workers.dev',
        syncToken: 'YOUR_SECRET_SYNC_TOKEN',
      },
      fetchMock,
    );

    await expect(client.listObjects()).rejects.toBeInstanceOf(R2ClientError);
    await expect(client.loadJsonFromR2('workspace.json')).rejects.toBeInstanceOf(R2ClientError);
    await expect(client.saveJsonToR2('workspace.json', '{}')).rejects.toBeInstanceOf(R2ClientError);
    await expect(client.deleteObjectFromR2('workspace.json')).rejects.toBeInstanceOf(
      R2ClientError,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('listObjects sends Authorization header to normalized URL and returns parsed objects', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: true,
          objects: [
            {
              key: 'backups/workspace.json',
              size: 1024,
              uploaded: '2026-12-16T03:00:00.000Z',
              kind: 'workspace',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const client = createR2Client(VALID_CONFIG, fetchMock);
    const items = await client.listObjects('backups/');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://my-gpa-worker.workers.dev/api/objects?prefix=backups%2F');
    expect(init?.method).toBe('GET');
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer super-secret-token-123');
    expect(items).toEqual([
      {
        key: 'backups/workspace.json',
        size: 1024,
        uploaded: '2026-12-16T03:00:00.000Z',
        kind: 'workspace',
      },
    ]);
  });

  it('listObjects omits prefix query param when prefix is omitted', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ ok: true, objects: [] }), { status: 200 }),
    );

    const client = createR2Client(VALID_CONFIG, fetchMock);
    const items = await client.listObjects();

    expect(fetchMock).toHaveBeenCalledWith(
      'https://my-gpa-worker.workers.dev/api/objects',
      expect.objectContaining({ method: 'GET' }),
    );
    expect(items).toEqual([]);
  });

  it('loadJsonFromR2 validates valid profile and workspace payloads', async () => {
    const profileJson = makeValidProfileJson();
    const workspaceJson = makeValidWorkspaceJson();

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(profileJson, { status: 200 }))
      .mockResolvedValueOnce(new Response(workspaceJson, { status: 200 }));

    const client = createR2Client(VALID_CONFIG, fetchMock);

    const loadedProfile = await client.loadJsonFromR2('profiles/sv-a.json');
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      'https://my-gpa-worker.workers.dev/api/objects/item?key=profiles%2Fsv-a.json',
      expect.objectContaining({ method: 'GET' }),
    );
    expect(loadedProfile.key).toBe('profiles/sv-a.json');
    expect(loadedProfile.result.kind).toBe('profile');

    const loadedWorkspace = await client.loadJsonFromR2('workspace.json');
    expect(loadedWorkspace.key).toBe('workspace.json');
    expect(loadedWorkspace.result.kind).toBe('workspace');
  });

  it('loadJsonFromR2 throws Vietnamese R2ClientError when remote JSON fails schema or contains __proto__', async () => {
    const invalidSchemaJson = JSON.stringify({ schemaVersion: 99, kind: 'profile' });
    const protoJson = '{"schemaVersion":1,"kind":"profile","__proto__":{"polluted":true}}';

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(invalidSchemaJson, { status: 200 }))
      .mockResolvedValueOnce(new Response(protoJson, { status: 200 }));

    const client = createR2Client(VALID_CONFIG, fetchMock);

    await expect(client.loadJsonFromR2('bad-schema.json')).rejects.toThrow(R2ClientError);
    await expect(client.loadJsonFromR2('proto.json')).rejects.toThrow(
      /Dữ liệu từ R2 không hợp lệ|__proto__|schemaVersion/i,
    );
  });

  it('saveJsonToR2 sends PUT with Content-Type and parses R2ObjectInfo', async () => {
    const payload = makeValidProfileJson();
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: true,
          key: 'profiles/sv-a.json',
          size: 512,
          uploaded: '2026-12-16T03:10:00.000Z',
          kind: 'profile',
        }),
        { status: 200 },
      ),
    );

    const client = createR2Client(VALID_CONFIG, fetchMock);
    const saved = await client.saveJsonToR2('profiles/sv-a.json', payload);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://my-gpa-worker.workers.dev/api/objects/item?key=profiles%2Fsv-a.json');
    expect(init?.method).toBe('PUT');
    expect(init?.body).toBe(payload);
    const headers = new Headers(init?.headers);
    expect(headers.get('Authorization')).toBe('Bearer super-secret-token-123');
    expect(headers.get('Content-Type')).toBe('application/json');
    expect(saved).toEqual({
      key: 'profiles/sv-a.json',
      size: 512,
      uploaded: '2026-12-16T03:10:00.000Z',
      kind: 'profile',
    });
    expect(init?.keepalive).toBeUndefined();
  });

  it('saveJsonToR2 passes keepalive: true when options.keepalive is true and payload <= 60 KiB', async () => {
    const exact60KiB = 'a'.repeat(60 * 1024);
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: true,
          key: 'profiles/small.json',
          size: 60 * 1024,
          uploaded: '2026-12-16T03:10:00.000Z',
          kind: 'profile',
        }),
        { status: 200 },
      ),
    );

    const client = createR2Client(VALID_CONFIG, fetchMock);
    await client.saveJsonToR2('profiles/small.json', exact60KiB, { keepalive: true });

    const [, init] = fetchMock.mock.calls[0];
    expect(init?.keepalive).toBe(true);
  });

  it('saveJsonToR2 omits keepalive when options.keepalive is true and UTF-8 byteLength > 60 KiB', async () => {
    // 21,000 Vietnamese 'ệ' chars: string length 21,000 <= 61,440, but 3 UTF-8 bytes each = 63,000 > 61,440
    const multibyteLarge = 'ệ'.repeat(21_000);
    const asciiOverLimit = 'a'.repeat(60 * 1024 + 1);
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ok: true,
            key: 'profiles/utf8.json',
            size: 63_000,
            uploaded: '2026-12-16T03:10:00.000Z',
            kind: 'profile',
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ok: true,
            key: 'profiles/ascii.json',
            size: 60 * 1024 + 1,
            uploaded: '2026-12-16T03:10:00.000Z',
            kind: 'profile',
          }),
          { status: 200 },
        ),
      );

    const client = createR2Client(VALID_CONFIG, fetchMock);
    await client.saveJsonToR2('profiles/utf8.json', multibyteLarge, { keepalive: true });
    await client.saveJsonToR2('profiles/ascii.json', asciiOverLimit, { keepalive: true });

    const [, firstInit] = fetchMock.mock.calls[0];
    const [, secondInit] = fetchMock.mock.calls[1];
    expect(firstInit && 'keepalive' in firstInit).toBe(false);
    expect(secondInit && 'keepalive' in secondInit).toBe(false);
  });

  it('deleteObjectFromR2 sends DELETE and resolves on 200', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ ok: true, key: 'old.json' }), { status: 200 }),
    );

    const client = createR2Client(VALID_CONFIG, fetchMock);
    await expect(client.deleteObjectFromR2('old.json')).resolves.toBeUndefined();

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://my-gpa-worker.workers.dev/api/objects/item?key=old.json');
    expect(init?.method).toBe('DELETE');
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer super-secret-token-123');
  });

  it('maps 401, 404, 413, server JSON { error }, and network rejections to Vietnamese R2ClientError', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: false, error: 'Unauthorized' }), { status: 401 }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: false, error: 'Object not found' }), { status: 404 }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: false, error: 'Payload exceeds 2MB limit' }), {
          status: 413,
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: false, error: 'Invalid object key' }), { status: 400 }),
      )
      .mockRejectedValueOnce(new TypeError('Failed to fetch'));

    const client = createR2Client(VALID_CONFIG, fetchMock);

    await expect(client.listObjects()).rejects.toMatchObject({
      name: 'R2ClientError',
      status: 401,
      message: expect.stringContaining('401'),
    });

    await expect(client.loadJsonFromR2('missing.json')).rejects.toMatchObject({
      name: 'R2ClientError',
      status: 404,
      message: expect.stringContaining('404'),
    });

    await expect(client.saveJsonToR2('huge.json', '{}')).rejects.toMatchObject({
      name: 'R2ClientError',
      status: 413,
      message: expect.stringContaining('413'),
    });

    await expect(client.deleteObjectFromR2('../bad.json')).rejects.toMatchObject({
      name: 'R2ClientError',
      status: 400,
      message: expect.stringContaining('Invalid object key'),
    });

    await expect(client.listObjects()).rejects.toMatchObject({
      name: 'R2ClientError',
      message: expect.stringMatching(/kết nối|mạng|CORS/i),
    });
  });
});
