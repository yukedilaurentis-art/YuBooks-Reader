import { auth } from '../firebase';
import { getApiUrl } from './ttsUtils';

export interface TelegramStatusResponse {
  ok: boolean;
  configured: boolean;
  connected: boolean;
  connectedAt: string | null;
}

export interface UserTelegramChannel {
  id: string;
  title: string;
  username: string | null;
  hasPhoto: boolean;
}

export interface TelegramSearchItem {
  id: string;
  channelId: string;
  channelTitle: string;
  messageId: string;
  title: string;
  author: string;
  source: string;
  format: 'PDF' | 'EPUB';
  preferredExt: 'pdf' | 'epub';
  sizeBytes?: number;
  sizeLabel?: string;
  downloadUrl: string;
  coverUrl?: string;
  language: 'PT';
  isTelegramPriority: boolean;
}

export async function getFreshIdToken(forceRefresh = false): Promise<string | null> {
  const user = auth.currentUser;
  if (!user) return null;
  try {
    return await user.getIdToken(forceRefresh);
  } catch {
    return null;
  }
}

export async function telegramAuthedFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const token = await getFreshIdToken();
  const headers = new Headers(init.headers || {});
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  const url = path.startsWith('http') ? path : getApiUrl(path);
  return fetch(url, { ...init, headers });
}

export async function fetchTelegramStatus(): Promise<TelegramStatusResponse> {
  const token = await getFreshIdToken();
  if (!token) {
    return { ok: true, configured: true, connected: false, connectedAt: null };
  }
  const res = await telegramAuthedFetch('/api/telegram/status');
  if (!res.ok) {
    return { ok: false, configured: true, connected: false, connectedAt: null };
  }
  const data = (await res.json()) as Partial<TelegramStatusResponse>;
  return {
    ok: true,
    configured: Boolean(data.configured),
    connected: Boolean(data.connected),
    connectedAt: typeof data.connectedAt === 'string' ? data.connectedAt : null,
  };
}

export async function sendTelegramCode(phone: string): Promise<{ ok: boolean; error?: string }> {
  const res = await telegramAuthedFetch('/api/telegram/send-code', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone }),
  });
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
  if (!res.ok) {
    return { ok: false, error: data.error || 'Falha ao enviar código. Tente de novo' };
  }
  return { ok: true };
}

export async function signInTelegram(payload: {
  code?: string;
  password?: string;
}): Promise<{ ok: boolean; needsPassword?: boolean; message?: string; error?: string; connectedAt?: string | null }> {
  const res = await telegramAuthedFetch('/api/telegram/sign-in', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    needsPassword?: boolean;
    message?: string;
    error?: string;
    connectedAt?: string | null;
  };
  if (data.needsPassword) {
    return {
      ok: false,
      needsPassword: true,
      message: data.message || 'Digite sua senha de duas etapas',
    };
  }
  if (!res.ok) {
    return { ok: false, error: data.error || 'Falha ao confirmar código. Tente de novo' };
  }
  return { ok: true, connectedAt: data.connectedAt || null };
}

export async function disconnectTelegram(): Promise<{ ok: boolean; error?: string }> {
  const res = await telegramAuthedFetch('/api/telegram/disconnect', {
    method: 'POST',
  });
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
  if (!res.ok) {
    return { ok: false, error: data.error || 'Não foi possível desconectar agora.' };
  }
  return { ok: true };
}

export async function fetchTelegramChannels(): Promise<UserTelegramChannel[]> {
  const token = await getFreshIdToken();
  if (!token) return [];
  const res = await telegramAuthedFetch('/api/telegram/channels');
  if (!res.ok) return [];
  const data = (await res.json().catch(() => ({}))) as { channels?: UserTelegramChannel[] };
  return Array.isArray(data.channels) ? data.channels : [];
}

// In-memory blob URL cache for authenticated Telegram channel photos and book covers
const authedBlobUrlCache = new Map<string, string>();
const authedBlobInFlight = new Map<string, Promise<string | null>>();

export function getCachedAuthedBlobUrl(path: string): string | null {
  return authedBlobUrlCache.get(path) || null;
}

export async function fetchAuthedImageBlobUrl(path: string): Promise<string | null> {
  const existing = authedBlobUrlCache.get(path);
  if (existing) return existing;

  const inflight = authedBlobInFlight.get(path);
  if (inflight) return inflight;

  const promise = (async () => {
    try {
      const res = await telegramAuthedFetch(path);
      if (!res.ok) return null;
      const blob = await res.blob();
      if (!blob || blob.size === 0) return null;
      const url = URL.createObjectURL(blob);
      authedBlobUrlCache.set(path, url);
      return url;
    } catch {
      return null;
    } finally {
      authedBlobInFlight.delete(path);
    }
  })();

  authedBlobInFlight.set(path, promise);
  return promise;
}

export function clearAuthedTelegramBlobCache(): void {
  for (const url of authedBlobUrlCache.values()) {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // ignore
    }
  }
  authedBlobUrlCache.clear();
}

export async function searchUserTelegram(
  query: string,
  channelId?: string,
  signal?: AbortSignal
): Promise<TelegramSearchItem[]> {
  const token = await getFreshIdToken();
  if (!token) return [];
  const params = new URLSearchParams();
  if (query.trim()) params.set('q', query.trim());
  if (channelId) params.set('channelId', channelId);
  const res = await telegramAuthedFetch(`/api/telegram/search?${params.toString()}`, { signal });
  if (!res.ok) return [];
  const data = (await res.json().catch(() => ({}))) as { results?: TelegramSearchItem[] };
  return Array.isArray(data.results) ? data.results : [];
}
