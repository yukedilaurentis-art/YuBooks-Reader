/**
 * Fetches a brief spoiler-free book synopsis from the free & unlimited
 * /api/books/summary backend (Wikipedia PT/EN + Open Library + Google Translate,
 * with silent Gemini fallback). Never throws.
 */
export async function fetchBookSynopsis(title: string): Promise<string | null> {
  const cleaned = (title || '').trim();
  if (cleaned.length < 2) return null;

  try {
    const res = await fetch(`/api/books/summary?q=${encodeURIComponent(cleaned)}`);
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
