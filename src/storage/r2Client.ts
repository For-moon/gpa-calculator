import { validateImportedPayload, type ImportValidationResult } from '../engine/validation';
import { isR2Configured, normalizeWorkerUrl, type R2Config } from '../r2.config';

export type R2ObjectKind = 'profile' | 'workspace' | null;

export type R2ObjectInfo = {
  key: string;
  size: number;
  uploaded: string;
  kind: R2ObjectKind;
};

export type R2LoadedPayload = {
  key: string;
  result: Extract<ImportValidationResult, { ok: true }>;
};

export class R2ClientError extends Error {
  readonly status?: number;

  constructor(message: string, status?: number) {
    super(message);
    this.name = 'R2ClientError';
    this.status = status;
  }
}

export type R2Client = {
  listObjects(prefix?: string): Promise<R2ObjectInfo[]>;
  loadJsonFromR2(key: string): Promise<R2LoadedPayload>;
  saveJsonToR2(
    key: string,
    jsonText: string,
    options?: { keepalive?: boolean },
  ): Promise<R2ObjectInfo>;
  deleteObjectFromR2(key: string): Promise<void>;
};

function normalizeObjectKind(value: unknown): R2ObjectKind {
  return value === 'profile' || value === 'workspace' ? value : null;
}

function parseObjectInfo(raw: unknown): R2ObjectInfo | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null;
  }
  const record = raw as Record<string, unknown>;
  if (
    typeof record.key !== 'string' ||
    typeof record.size !== 'number' ||
    !Number.isFinite(record.size) ||
    typeof record.uploaded !== 'string'
  ) {
    return null;
  }
  return {
    key: record.key,
    size: record.size,
    uploaded: record.uploaded,
    kind: normalizeObjectKind(record.kind),
  };
}

async function extractServerError(response: Response): Promise<string | null> {
  try {
    const text = await response.text();
    if (!text.trim()) {
      return null;
    }
    const parsed: unknown = JSON.parse(text);
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      !Array.isArray(parsed) &&
      typeof (parsed as { error?: unknown }).error === 'string'
    ) {
      const message = (parsed as { error: string }).error.trim();
      return message.length > 0 ? message : null;
    }
    return null;
  } catch {
    return null;
  }
}

function buildHttpError(status: number, serverError: string | null): R2ClientError {
  if (status === 401) {
    const detail = serverError ?? 'Mã SYNC_TOKEN không hợp lệ hoặc chưa được cấu hình.';
    return new R2ClientError(`Xác thực R2 thất bại (401): ${detail}`, 401);
  }
  if (status === 404) {
    const detail = serverError ?? 'Không tìm thấy tệp dữ liệu trên R2.';
    return new R2ClientError(`Không tìm thấy tệp trên R2 (404): ${detail}`, 404);
  }
  if (status === 413) {
    const detail = serverError ?? 'Dung lượng tệp vượt quá giới hạn tối đa 2MB.';
    return new R2ClientError(`Dữ liệu quá lớn (413): ${detail}`, 413);
  }
  if (serverError) {
    return new R2ClientError(`Lỗi từ R2 Worker (${status}): ${serverError}`, status);
  }
  return new R2ClientError(`Yêu cầu tới R2 thất bại (HTTP ${status}).`, status);
}

async function parseJsonResponse<T>(response: Response, errorMessage: string): Promise<T> {
  try {
    const text = await response.text();
    return JSON.parse(text) as T;
  } catch {
    throw new R2ClientError(errorMessage, response.status);
  }
}

const R2_KEEPALIVE_MAX_BYTES = 60 * 1024;

/**
 * Creates a typed Cloudflare R2 Worker API client with bearer auth, Vietnamese error mapping,
 * and strict schema validation for loaded JSON documents.
 */
export function createR2Client(config: R2Config, fetchFn: typeof fetch = fetch): R2Client {
  const configured = isR2Configured(config);
  const baseUrl = normalizeWorkerUrl(config.workerUrl);
  const token = typeof config.syncToken === 'string' ? config.syncToken.trim() : '';

  function assertConfigured(): void {
    if (!configured) {
      throw new R2ClientError(
        'Cloudflare R2 chưa được cấu hình. Vui lòng cập nhật Worker URL và SYNC_TOKEN hợp lệ.',
      );
    }
  }

  function assertValidKey(key: string): void {
    if (typeof key !== 'string' || key.trim().length === 0) {
      throw new R2ClientError('Tên tệp trên R2 không được để trống.');
    }
  }

  function buildAuthHeaders(extra?: Record<string, string>): Record<string, string> {
    return {
      Authorization: `Bearer ${token}`,
      ...extra,
    };
  }

  async function executeRequest(url: string, init: RequestInit): Promise<Response> {
    let response: Response;
    try {
      response = await fetchFn(url, init);
    } catch {
      throw new R2ClientError(
        'Không thể kết nối tới Cloudflare Worker R2 (lỗi mạng hoặc CORS). Vui lòng kiểm tra cấu hình và kết nối mạng.',
      );
    }

    if (!response.ok) {
      const serverError = await extractServerError(response);
      throw buildHttpError(response.status, serverError);
    }

    return response;
  }

  return {
    async listObjects(prefix?: string): Promise<R2ObjectInfo[]> {
      assertConfigured();
      const trimmedPrefix = typeof prefix === 'string' ? prefix.trim() : '';
      const url = trimmedPrefix
        ? `${baseUrl}/api/objects?prefix=${encodeURIComponent(trimmedPrefix)}`
        : `${baseUrl}/api/objects`;

      const response = await executeRequest(url, {
        method: 'GET',
        headers: buildAuthHeaders(),
      });

      const data = await parseJsonResponse<{ objects?: unknown }>(
        response,
        'Phản hồi danh sách tệp từ R2 không phải JSON hợp lệ.',
      );

      if (!Array.isArray(data?.objects)) {
        throw new R2ClientError('Phản hồi danh sách tệp từ R2 không đúng định dạng.');
      }

      const items: R2ObjectInfo[] = [];
      for (const rawItem of data.objects) {
        const parsed = parseObjectInfo(rawItem);
        if (!parsed) {
          throw new R2ClientError('Danh sách tệp từ R2 chứa mục dữ liệu không hợp lệ.');
        }
        items.push(parsed);
      }
      return items;
    },

    async loadJsonFromR2(key: string): Promise<R2LoadedPayload> {
      assertConfigured();
      assertValidKey(key);

      const url = `${baseUrl}/api/objects/item?key=${encodeURIComponent(key)}`;
      const response = await executeRequest(url, {
        method: 'GET',
        headers: buildAuthHeaders(),
      });

      const rawText = await response.text();
      const validated = validateImportedPayload(rawText);
      if (!validated.ok) {
        const firstError = validated.errors[0] ?? 'Dữ liệu không đạt kiểm tra schema.';
        throw new R2ClientError(`Dữ liệu từ R2 không hợp lệ: ${firstError}`);
      }

      return {
        key,
        result: validated,
      };
    },

    async saveJsonToR2(
      key: string,
      jsonText: string,
      options?: { keepalive?: boolean },
    ): Promise<R2ObjectInfo> {
      assertConfigured();
      assertValidKey(key);

      const url = `${baseUrl}/api/objects/item?key=${encodeURIComponent(key)}`;
      const init: RequestInit = {
        method: 'PUT',
        headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
        body: jsonText,
      };
      if (options?.keepalive === true) {
        const byteLength = new TextEncoder().encode(jsonText).byteLength;
        // Omit keepalive above 60 KiB so browsers do not reject on the 64 KiB keepalive cap.
        if (byteLength <= R2_KEEPALIVE_MAX_BYTES) {
          init.keepalive = true;
        }
      }

      const response = await executeRequest(url, init);

      const data = await parseJsonResponse<unknown>(
        response,
        'Phản hồi lưu tệp từ R2 không phải JSON hợp lệ.',
      );

      const parsed = parseObjectInfo(data);
      if (!parsed) {
        throw new R2ClientError('Phản hồi lưu tệp từ R2 không đúng định dạng đối tượng.');
      }
      return parsed;
    },

    async deleteObjectFromR2(key: string): Promise<void> {
      assertConfigured();
      assertValidKey(key);

      const url = `${baseUrl}/api/objects/item?key=${encodeURIComponent(key)}`;
      await executeRequest(url, {
        method: 'DELETE',
        headers: buildAuthHeaders(),
      });
    },
  };
}
