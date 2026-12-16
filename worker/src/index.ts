export interface WorkerEnv {
  GPA_BUCKET: R2Bucket;
  SYNC_TOKEN?: string;
  ALLOWED_ORIGIN?: string;
}

export type DocumentKind = 'profile' | 'workspace';

type R2ListOptionsWithInclude = R2ListOptions & {
  include?: Array<'httpMetadata' | 'customMetadata'>;
};

const MAX_OBJECT_BYTES = 2 * 1024 * 1024;
const MAX_LIST_KEYS = 500;
const LIST_PAGE_LIMIT = 100;
const OBJECT_KEY_REGEX = /^(?!.*\/\/)(?!.*\.\.)[a-zA-Z0-9][a-zA-Z0-9._/-]{0,194}\.json$/;
const OBJECT_PREFIX_REGEX = /^(?!.*\/\/)(?!.*\.\.)[a-zA-Z0-9][a-zA-Z0-9._/-]{0,199}$/;
const textEncoder = new TextEncoder();

export function validateObjectKey(key: string | null): key is string {
  return typeof key === 'string' && OBJECT_KEY_REGEX.test(key);
}

function buildCorsHeaders(env: WorkerEnv, extraHeaders?: HeadersInit): Headers {
  const allowedOrigin = (env.ALLOWED_ORIGIN || '*').trim() || '*';
  const headers = new Headers(extraHeaders);
  headers.set('Access-Control-Allow-Origin', allowedOrigin);
  headers.set('Access-Control-Allow-Methods', 'GET, PUT, DELETE, OPTIONS');
  headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  headers.set('Access-Control-Max-Age', '86400');
  if (allowedOrigin !== '*') {
    headers.set('Vary', 'Origin');
  }
  return headers;
}

function jsonResponse(
  env: WorkerEnv,
  status: number,
  payload: unknown,
  extraHeaders?: HeadersInit,
): Response {
  const headers = buildCorsHeaders(env, extraHeaders);
  headers.set('Content-Type', 'application/json; charset=utf-8');
  return new Response(JSON.stringify(payload), { status, headers });
}

function jsonError(
  env: WorkerEnv,
  status: number,
  error: string,
  extraHeaders?: HeadersInit,
): Response {
  return jsonResponse(env, status, { ok: false, error }, extraHeaders);
}

async function sha256Bytes(value: string): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest('SHA-256', textEncoder.encode(value));
  return new Uint8Array(digest);
}

async function verifyBearerToken(provided: string, expected: string): Promise<boolean> {
  const [providedDigest, expectedDigest] = await Promise.all([
    sha256Bytes(provided),
    sha256Bytes(expected),
  ]);
  if (providedDigest.length !== expectedDigest.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < providedDigest.length; i += 1) {
    diff |= providedDigest[i] ^ expectedDigest[i];
  }
  return diff === 0;
}

function extractBearerToken(request: Request): string | null {
  const authHeader = request.headers.get('Authorization');
  if (!authHeader) return null;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader);
  if (!match) return null;
  const token = match[1].trim();
  return token.length > 0 ? token : null;
}

function parsePrefixParam(
  rawPrefix: string | null,
): { ok: true; prefix?: string } | { ok: false; error: string } {
  if (rawPrefix === null || rawPrefix === '') {
    return { ok: true, prefix: undefined };
  }
  if (!OBJECT_PREFIX_REGEX.test(rawPrefix)) {
    return { ok: false, error: 'Invalid prefix parameter' };
  }
  return { ok: true, prefix: rawPrefix };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function inferDocumentKind(parsed: Record<string, unknown>): DocumentKind | null {
  if (parsed.kind === 'profile' && isPlainObject(parsed.profile)) {
    return 'profile';
  }
  if (
    (parsed.kind === 'workspace' && isPlainObject(parsed.workspace)) ||
    (parsed.kind === undefined && Array.isArray(parsed.profiles))
  ) {
    return 'workspace';
  }
  return null;
}

async function handleListObjects(env: WorkerEnv, url: URL): Promise<Response> {
  const prefixResult = parsePrefixParam(url.searchParams.get('prefix'));
  if (!prefixResult.ok) {
    return jsonError(env, 400, prefixResult.error);
  }

  const collected: R2Object[] = [];
  let cursor: string | undefined;
  let scannedCount = 0;

  while (scannedCount < MAX_LIST_KEYS) {
    const listOptions: R2ListOptionsWithInclude = {
      limit: LIST_PAGE_LIMIT,
      include: ['customMetadata'],
      ...(prefixResult.prefix ? { prefix: prefixResult.prefix } : {}),
      ...(cursor ? { cursor } : {}),
    };

    const page = await env.GPA_BUCKET.list(listOptions as R2ListOptions);
    scannedCount += page.objects.length;

    for (const obj of page.objects) {
      if (obj.key.endsWith('.json')) {
        collected.push(obj);
      }
    }

    if (page.objects.length === 0 || !page.truncated || !('cursor' in page) || !page.cursor) {
      break;
    }
    cursor = page.cursor;
  }

  const objects = collected
    .sort((a, b) => b.uploaded.getTime() - a.uploaded.getTime())
    .slice(0, MAX_LIST_KEYS)
    .map((obj) => {
      const rawKind = obj.customMetadata?.kind;
      const kind: DocumentKind | null =
        rawKind === 'profile' || rawKind === 'workspace' ? rawKind : null;
      return {
        key: obj.key,
        size: obj.size,
        uploaded: obj.uploaded.toISOString(),
        kind,
      };
    });

  return jsonResponse(env, 200, { ok: true, objects });
}

async function handleGetObject(env: WorkerEnv, url: URL): Promise<Response> {
  const key = url.searchParams.get('key');
  if (!validateObjectKey(key)) {
    return jsonError(env, 400, 'Invalid object key');
  }

  const obj = await env.GPA_BUCKET.get(key);
  if (!obj) {
    return jsonError(env, 404, 'Object not found');
  }

  const bodyText = await obj.text();
  const headers = buildCorsHeaders(env, {
    'Content-Type': 'application/json; charset=utf-8',
  });
  return new Response(bodyText, { status: 200, headers });
}

async function handlePutObject(request: Request, env: WorkerEnv, url: URL): Promise<Response> {
  const key = url.searchParams.get('key');
  if (!validateObjectKey(key)) {
    return jsonError(env, 400, 'Invalid object key');
  }

  const contentLengthHeader = request.headers.get('Content-Length');
  if (contentLengthHeader !== null) {
    const declaredLength = Number(contentLengthHeader);
    if (Number.isFinite(declaredLength) && declaredLength > MAX_OBJECT_BYTES) {
      return jsonError(env, 413, 'Payload exceeds 2MB limit');
    }
  }

  const bodyText = await request.text();
  const byteLength = textEncoder.encode(bodyText).byteLength;
  if (byteLength > MAX_OBJECT_BYTES) {
    return jsonError(env, 413, 'Payload exceeds 2MB limit');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return jsonError(env, 400, 'Request body must be valid JSON');
  }

  if (!isPlainObject(parsed) || parsed.schemaVersion !== 1) {
    return jsonError(env, 400, 'Payload must be a JSON object with schemaVersion === 1');
  }

  const kind = inferDocumentKind(parsed);
  if (!kind) {
    return jsonError(env, 400, 'Payload must describe a valid profile or workspace document');
  }

  const result = await env.GPA_BUCKET.put(key, bodyText, {
    httpMetadata: {
      contentType: 'application/json; charset=utf-8',
    },
    customMetadata: { kind },
  });

  return jsonResponse(env, 200, {
    ok: true,
    key,
    size: byteLength,
    uploaded: result?.uploaded?.toISOString() ?? new Date().toISOString(),
    kind,
  });
}

async function handleDeleteObject(env: WorkerEnv, url: URL): Promise<Response> {
  const key = url.searchParams.get('key');
  if (!validateObjectKey(key)) {
    return jsonError(env, 400, 'Invalid object key');
  }

  await env.GPA_BUCKET.delete(key);
  return jsonResponse(env, 200, { ok: true, key });
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    try {
      if (request.method === 'OPTIONS') {
        return new Response(null, {
          status: 204,
          headers: buildCorsHeaders(env),
        });
      }

      const configuredToken = typeof env.SYNC_TOKEN === 'string' ? env.SYNC_TOKEN.trim() : '';
      if (!configuredToken) {
        return jsonError(env, 500, 'Server sync token is not configured');
      }

      const providedToken = extractBearerToken(request);
      if (!providedToken || !(await verifyBearerToken(providedToken, configuredToken))) {
        return jsonError(env, 401, 'Unauthorized');
      }

      const url = new URL(request.url);
      if (url.pathname === '/api/objects') {
        if (request.method === 'GET') {
          return await handleListObjects(env, url);
        }
        return jsonError(env, 405, 'Method not allowed', { Allow: 'GET, OPTIONS' });
      }

      if (url.pathname === '/api/objects/item') {
        if (request.method === 'GET') {
          return await handleGetObject(env, url);
        }
        if (request.method === 'PUT') {
          return await handlePutObject(request, env, url);
        }
        if (request.method === 'DELETE') {
          return await handleDeleteObject(env, url);
        }
        return jsonError(env, 405, 'Method not allowed', {
          Allow: 'GET, PUT, DELETE, OPTIONS',
        });
      }

      return jsonError(env, 404, 'Not found');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Internal server error';
      return jsonError(env, 500, message);
    }
  },
};
