import { isCapacitorNative } from './ttsUtils';
import { fetchBookSummaryDirect } from './nativeApiFallback';

/**
 * Fetches a brief spoiler-free book synopsis from /api/books/summary on web,
 * or directly from Wikipedia PT/EN + Open Library + Google Translate inside
 * standalone Capacitor iOS/Android builds. Never throws.
 */
export async function fetchBookSynopsis(title: string, author?: string): Promise<string | null> {
  const cleaned = (title || '').trim();
  const cleanedAuthor = (author || '').trim();
  if (cleaned.length < 2) return null;

  try {
    if (isCapacitorNative()) {
      const direct = await fetchBookSummaryDirect(cleaned, cleanedAuthor || undefined);
      return direct?.summary ? direct.summary.trim().slice(0, 950) : null;
    }
    const params = new URLSearchParams({ q: cleaned });
    if (cleanedAuthor) params.set('author', cleanedAuthor);
    const res = await fetch(`/api/books/summary?${params.toString()}`);
    if (!res.ok) return null;
    const rawText = await res.text();
    if (!rawText) return null;
    const data = JSON.parse(rawText);
    if (typeof data?.summary === 'string' && data.summary.trim().length > 0) {
      return data.summary.trim().slice(0, 950);
    }
    return null;
  } catch {
    return null;
  }
}
