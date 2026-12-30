import { searchTelegramChannelBooks, getTelegramRecentBooks } from "./telegramLibrary";

export type DiscoverSourceName =
  | "Nossa Biblioteca"
  | "Project Gutenberg"
  | "Wikisource"
  | "Domínio Público"
  | "Brasiliana USP"
  | "Biblioteca Nacional"
  | "SciELO Livros"
  | "Edições Câmara"
  | "Senado"
  | "Internet Archive";

export const DISCOVER_SOURCES: DiscoverSourceName[] = [
  "Nossa Biblioteca",
  "Project Gutenberg",
  "Wikisource",
  "Domínio Público",
  "Brasiliana USP",
  "Biblioteca Nacional",
  "SciELO Livros",
  "Edições Câmara",
  "Senado",
  "Internet Archive",
];

export interface DiscoverBook {
  id: string;
  title: string;
  author: string;
  source: DiscoverSourceName;
  format: "EPUB" | "PDF" | "EPUB, PDF";
  preferredExt: "epub" | "pdf";
  downloadUrl?: string;
  epubUrl?: string;
  pdfUrl?: string;
  resolveUrl?: string;
  coverUrl?: string;
  synopsis?: string;
  sizeLabel?: string;
  year?: number;
  subjects?: string[];
  popularity?: number;
  language: "PT";
  isTelegramPriority?: boolean;
}

export interface GenreDefinition {
  slug: string;
  label: string;
  queries: string[];
  gutendexTopic?: string;
  archiveSubject?: string;
}

export const DISCOVER_GENRES: GenreDefinition[] = [
  {
    slug: "classicos_brasileiros",
    label: "Clássicos brasileiros",
    queries: ["Machado de Assis", "José de Alencar", "Lima Barreto", "Euclides da Cunha", "Aluísio Azevedo"],
    gutendexTopic: "brazil",
    archiveSubject: "brazilian literature",
  },
  {
    slug: "terror",
    label: "Terror",
    queries: ["terror", "horror", "Drácula", "Frankenstein", "Edgar Allan Poe", "assombração"],
    gutendexTopic: "horror",
    archiveSubject: "horror",
  },
  {
    slug: "romance",
    label: "Romance",
    queries: ["romance", "amor", "Dom Casmurro", "Senhora", "Iracema", "paixão"],
    gutendexTopic: "romance",
    archiveSubject: "romance",
  },
  {
    slug: "fantasia",
    label: "Fantasia",
    queries: ["fantasia", "contos de fadas", "Alice", "mitologia", "aventura", "lendas"],
    gutendexTopic: "fantasy",
    archiveSubject: "fantasy",
  },
  {
    slug: "misterio",
    label: "Mistério",
    queries: ["mistério", "detetive", "Sherlock Holmes", "crime", "enigma", "policial"],
    gutendexTopic: "mystery",
    archiveSubject: "mystery",
  },
  {
    slug: "poesia",
    label: "Poesia",
    queries: ["poesia", "poemas", "Fernando Pessoa", "Castro Alves", "Olavo Bilac", "sonetos"],
    gutendexTopic: "poetry",
    archiveSubject: "poetry",
  },
  {
    slug: "livros_curtos",
    label: "Livros curtos",
    queries: ["contos", "novela", "crônicas", "fábulas", "O Alienista"],
    gutendexTopic: "short stories",
    archiveSubject: "short stories",
  },
  {
    slug: "autores_brasileiros",
    label: "Autores brasileiros",
    queries: ["Machado de Assis", "Cruz e Sousa", "Monteiro Lobato", "Joaquim Nabuco", "Raul Pompeia", "Júlia Lopes de Almeida"],
    archiveSubject: "brasil",
  },
  {
    slug: "historia_brasil",
    label: "História do Brasil",
    queries: ["história do Brasil", "império", "república", "independência", "bandeirantes"],
    archiveSubject: "historia do brasil",
  },
  {
    slug: "ciencia",
    label: "Ciência",
    queries: ["ciência", "física", "biologia", "astronomia", "Darwin", "medicina"],
    gutendexTopic: "science",
    archiveSubject: "science",
  },
  {
    slug: "filosofia",
    label: "Filosofia",
    queries: ["filosofia", "Platão", "Aristóteles", "ética", "estoicismo", "Sêneca"],
    gutendexTopic: "philosophy",
    archiveSubject: "philosophy",
  },
  {
    slug: "infantil",
    label: "Infantil",
    queries: ["infantil", "fábulas", "crianças", "Esopo", "Grimm", "Andersen"],
    gutendexTopic: "children",
    archiveSubject: "children",
  },
];

// ---- Caches ----
interface CacheEntry<T> {
  expiresAt: number;
  data: T;
}

const SEARCH_TTL_MS = 10 * 60 * 1000;
const GENRE_TTL_MS = 25 * 60 * 1000;
const DETAIL_TTL_MS = 30 * 60 * 1000;
const DICT_TTL_MS = 24 * 60 * 60 * 1000;

const sourceSearchCache = new Map<string, CacheEntry<DiscoverBook[]>>();
const genreCache = new Map<string, CacheEntry<DiscoverBook[]>>();
const detailCache = new Map<string, CacheEntry<Partial<DiscoverBook>>>();
const dictCache = new Map<string, CacheEntry<DictionaryResult | null>>();

function setLru<T>(map: Map<string, CacheEntry<T>>, key: string, data: T, ttlMs: number, maxSize = 200) {
  if (map.has(key)) map.delete(key);
  else if (map.size >= maxSize) {
    const oldest = map.keys().next().value;
    if (oldest) map.delete(oldest);
  }
  map.set(key, { expiresAt: Date.now() + ttlMs, data });
}

function getLru<T>(map: Map<string, CacheEntry<T>>, key: string): T | undefined {
  const entry = map.get(key);
  if (!entry) return undefined;
  if (entry.expiresAt <= Date.now()) {
    map.delete(key);
    return undefined;
  }
  return entry.data;
}

// ---- Text & Normalization ----
export function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function decodeHtml(input: string): string {
  return input
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCharCode(Number(dec)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function stripTags(input: string): string {
  return decodeHtml(input.replace(/<[^>]+>/g, " "));
}

function cleanBookTitle(title: string): string {
  return decodeHtml(title)
    .replace(/\s*\(Portuguese\)\s*$/i, "")
    .replace(/\s*\[Português\]\s*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

function formatGutenbergAuthor(name: string): string {
  const cleaned = decodeHtml(name).trim();
  const match = /^([^,]+),\s*(.+)$/.exec(cleaned);
  if (match && match[2].length > 1 && !/\b(jr|sr|filho|neto|sobrinho)\b/i.test(match[2])) {
    return `${match[2].trim()} ${match[1].trim()}`;
  }
  return cleaned;
}

function isLikelyPortugueseText(text: string): boolean {
  const n = normalizeText(text);
  if (!n) return false;
  return /\b(de|do|da|dos|das|o|a|os|as|um|uma|em|no|na|para|com|por|historia|contos|romance|poesia|livro|brasil|brasileiro|guerra|vida|amor|tempo|noite|alma|grande|pequeno)\b/.test(n) || /[ãõçáéíóúâêôà]/i.test(text);
}

async function fetchWithTimeout(
  url: string,
  timeoutMs: number,
  headers: Record<string, string> = {}
): Promise<Response | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        "User-Agent": "YuBooksReader/1.0 (+https://yubooks.app)",
        ...headers,
      },
    });
    if (!res.ok) return null;
    return res;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJson(url: string, timeoutMs: number): Promise<any | null> {
  const res = await fetchWithTimeout(url, timeoutMs, { Accept: "application/json" });
  if (!res) return null;
  try {
    return await res.json();
  } catch {
    return null;
  }
}

async function fetchText(url: string, timeoutMs: number, headers: Record<string, string> = {}): Promise<string | null> {
  const res = await fetchWithTimeout(url, timeoutMs, headers);
  if (!res) return null;
  try {
    return await res.text();
  } catch {
    return null;
  }
}

// ---- Individual Source Adapters ----

async function searchNossaBibliotecaSource(query: string): Promise<DiscoverBook[]> {
  const items = await searchTelegramChannelBooks(query, 30);
  return items.map((item) => ({
    id: item.id,
    title: cleanBookTitle(item.title),
    author: item.author || "",
    source: "Nossa Biblioteca",
    format: item.format,
    preferredExt: item.preferredExt,
    downloadUrl: item.downloadUrl,
    epubUrl: item.format === "EPUB" ? item.downloadUrl : undefined,
    pdfUrl: item.format === "PDF" ? item.downloadUrl : undefined,
    coverUrl: item.coverUrl,
    sizeLabel: item.sizeLabel,
    language: "PT",
    isTelegramPriority: true,
    popularity: 100000,
  }));
}

function parseGutendexResults(data: any): DiscoverBook[] {
  if (!Array.isArray(data?.results)) return [];
  const books: DiscoverBook[] = [];
  for (const b of data.results) {
    if (!b?.id || !b?.title) continue;
    const langs: string[] = Array.isArray(b.languages) ? b.languages : [];
    if (!langs.includes("pt")) continue;

    const epubUrl =
      typeof b.formats?.["application/epub+zip"] === "string"
        ? b.formats["application/epub+zip"]
        : undefined;
    const pdfUrl =
      typeof b.formats?.["application/pdf"] === "string"
        ? b.formats["application/pdf"]
        : undefined;
    if (!epubUrl && !pdfUrl) continue;

    const rawAuthor =
      Array.isArray(b.authors) && b.authors[0]?.name
        ? formatGutenbergAuthor(String(b.authors[0].name))
        : "";
    const summary =
      Array.isArray(b.summaries) && typeof b.summaries[0] === "string"
        ? b.summaries[0].replace(/\s*\(This is an automatically generated summary\.\)\s*/gi, "").trim()
        : undefined;
    const coverUrl =
      typeof b.formats?.["image/jpeg"] === "string"
        ? b.formats["image/jpeg"]
        : `https://www.gutenberg.org/cache/epub/${b.id}/pg${b.id}.cover.medium.jpg`;

    books.push({
      id: `pg-${b.id}`,
      title: cleanBookTitle(String(b.title)),
      author: rawAuthor,
      source: "Project Gutenberg",
      format: epubUrl && pdfUrl ? "EPUB, PDF" : epubUrl ? "EPUB" : "PDF",
      preferredExt: epubUrl ? "epub" : "pdf",
      downloadUrl: epubUrl || pdfUrl,
      epubUrl,
      pdfUrl,
      resolveUrl: `https://www.gutenberg.org/ebooks/${b.id}`,
      coverUrl,
      synopsis: summary,
      subjects: Array.isArray(b.subjects) ? b.subjects.slice(0, 6).map(String) : undefined,
      popularity: typeof b.download_count === "number" ? b.download_count : 0,
      language: "PT",
    });
  }
  return books;
}

async function searchGutenbergOpds(query: string, timeoutMs = 4500): Promise<DiscoverBook[]> {
  const fullQuery = query ? `l.pt ${query}` : "l.pt";
  const url = `https://www.gutenberg.org/ebooks/search.opds/?query=${encodeURIComponent(fullQuery)}&sort_order=downloads`;
  const xml = await fetchText(url, timeoutMs, { Accept: "application/atom+xml,application/xml" });
  if (!xml) return [];

  const books: DiscoverBook[] = [];
  const entries = xml.split(/<entry>/i).slice(1);
  for (const entry of entries) {
    if (books.length >= 20) break;
    const idMatch = /ebooks\/(\d+)/i.exec(entry);
    const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(entry);
    if (!idMatch?.[1] || !titleMatch?.[1]) continue;

    const bookId = idMatch[1];
    const title = cleanBookTitle(stripTags(titleMatch[1]));
    if (!title) continue;

    const authorMatch = /<author>[\s\S]*?<name[^>]*>([\s\S]*?)<\/name>/i.exec(entry);
    const authorName = authorMatch?.[1] ? stripTags(authorMatch[1]) : "";
    const contentMatch = /<content[^>]*>([\s\S]*?)<\/content>/i.exec(entry);
    const dlMatch = contentMatch?.[1] ? /(\d+)\s+download/i.exec(contentMatch[1]) : null;
    const downloads = dlMatch ? parseInt(dlMatch[1], 10) : 0;

    // OPDS content often has author name if not in <author>
    let author = authorName && authorName !== "Project Gutenberg" ? formatGutenbergAuthor(authorName) : "";
    if (!author && contentMatch?.[1]) {
      const cText = stripTags(contentMatch[1]);
      if (!/^\d+\s+download/i.test(cText)) {
        author = formatGutenbergAuthor(cText.split(/\r?\n/)[0].slice(0, 70));
      }
    }

    books.push({
      id: `pg-${bookId}`,
      title,
      author,
      source: "Project Gutenberg",
      format: "EPUB",
      preferredExt: "epub",
      downloadUrl: `https://www.gutenberg.org/ebooks/${bookId}.epub.images`,
      epubUrl: `https://www.gutenberg.org/ebooks/${bookId}.epub.images`,
      resolveUrl: `https://www.gutenberg.org/ebooks/${bookId}`,
      coverUrl: `https://www.gutenberg.org/cache/epub/${bookId}/pg${bookId}.cover.medium.jpg`,
      popularity: downloads,
      language: "PT",
    });
  }
  return books;
}

async function searchGutenbergSource(query: string): Promise<DiscoverBook[]> {
  // Fast OPDS first in parallel with short-timeout Gutendex so results arrive in <1s
  const [opds, gutendex] = await Promise.all([
    searchGutenbergOpds(query, 2200),
    fetchJson(
      `https://gutendex.com/books/?languages=pt&search=${encodeURIComponent(query)}&sort=popular`,
      2200
    ),
  ]);
  return dedupeBooks([...parseGutendexResults(gutendex), ...opds]);
}

async function browseGutenberg(topic?: string, page = 1, sort: "popular" | "ascending" | "descending" = "popular"): Promise<DiscoverBook[]> {
  const params = new URLSearchParams({ languages: "pt", page: String(page), sort });
  if (topic) params.set("topic", topic);
  // Race fast OPDS against Gutendex with a tight 2.4s timeout so genre rows never stall
  const [opds, gutendex] = await Promise.all([
    searchGutenbergOpds(topic || "", 2200),
    fetchJson(`https://gutendex.com/books/?${params.toString()}`, 2400),
  ]);
  const merged = dedupeBooks([...parseGutendexResults(gutendex), ...opds]);
  return merged;
}

async function searchWikisourceSource(query: string): Promise<DiscoverBook[]> {
  const url = `https://pt.wikisource.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
    query
  )}&srnamespace=0&srlimit=16&format=json`;
  const data = await fetchJson(url, 4000);
  const hits: any[] = Array.isArray(data?.query?.search) ? data.query.search : [];
  if (hits.length === 0) return [];

  // Filter out chapter subpages and index/disambiguation clutter
  const cleanHits = hits.filter((h) => {
    const t = String(h?.title || "");
    if (!t || t.includes("/")) return false;
    if (/^(Página|Galeria|Anexo|Categoria|Predefinição|Autor|Índice|Wikipédia):/i.test(t)) return false;
    if (/desambiguação/i.test(t)) return false;
    return (h.size || 0) >= 800;
  }).slice(0, 12);

  if (cleanHits.length === 0) return [];

  // Fetch extracts/thumbnails in one batched call
  const titlesParam = cleanHits.map((h) => h.title).join("|");
  const detailData = await fetchJson(
    `https://pt.wikisource.org/w/api.php?action=query&titles=${encodeURIComponent(
      titlesParam
    )}&prop=pageimages|extracts&piprop=thumbnail&pithumbsize=420&exintro=1&explaintext=1&exchars=320&format=json`,
    3500
  );
  const pagesObj = detailData?.query?.pages || {};
  const metaByTitle = new Map<string, { coverUrl?: string; synopsis?: string }>();
  for (const p of Object.values<any>(pagesObj)) {
    if (!p?.title) continue;
    const rawExtract = typeof p.extract === "string" ? p.extract.trim() : "";
    metaByTitle.set(String(p.title), {
      coverUrl: typeof p.thumbnail?.source === "string" ? p.thumbnail.source : undefined,
      synopsis: rawExtract && rawExtract.length > 40 ? rawExtract : undefined,
    });
  }

  return cleanHits.map((h) => {
    const title = String(h.title).trim();
    const meta = metaByTitle.get(title) || {};
    const epubUrl = `https://ws-export.wmcloud.org/?lang=pt&page=${encodeURIComponent(
      title.replace(/ /g, "_")
    )}&format=epub`;

    return {
      id: `ws-${h.pageid || encodeURIComponent(title)}`,
      title: cleanBookTitle(title),
      author: "",
      source: "Wikisource",
      format: "EPUB",
      preferredExt: "epub",
      downloadUrl: epubUrl,
      epubUrl,
      resolveUrl: `https://pt.wikisource.org/wiki/${encodeURIComponent(title.replace(/ /g, "_"))}`,
      coverUrl: meta.coverUrl,
      synopsis: meta.synopsis,
      popularity: typeof h.size === "number" ? Math.min(5000, Math.round(h.size / 40)) : 50,
      language: "PT",
    };
  });
}

async function searchInternetArchiveSource(
  query: string,
  sort: "downloads" | "date" = "downloads",
  page = 1,
  rows = 18
): Promise<DiscoverBook[]> {
  const safeQ = query.replace(/[()"]/g, " ").trim();
  const fullQ = safeQ
    ? `(${safeQ}) AND language:por AND mediatype:texts AND (format:EPUB OR format:"Text PDF" OR format:PDF)`
    : `language:por AND mediatype:texts AND (format:EPUB OR format:"Text PDF" OR format:PDF)`;
  const sortField = sort === "date" ? "publicdate desc" : "downloads desc";
  const url = `https://archive.org/advancedsearch.php?q=${encodeURIComponent(
    fullQ
  )}&fl[]=identifier,title,creator,year,format,downloads,description,subject&sort[]=${encodeURIComponent(
    sortField
  )}&rows=${rows}&page=${page}&output=json`;

  const data = await fetchJson(url, 5000);
  const docs: any[] = Array.isArray(data?.response?.docs) ? data.response.docs : [];
  const books: DiscoverBook[] = [];

  for (const doc of docs) {
    if (!doc?.identifier || !doc?.title) continue;
    const rawTitle = Array.isArray(doc.title) ? String(doc.title[0]) : String(doc.title);
    const title = cleanBookTitle(rawTitle);
    if (!title || title.length < 2) continue;

    // Skip obvious serials/journals/magazines clutter if unrelated
    const formats: string[] = Array.isArray(doc.format) ? doc.format : [];
    const hasEpub = formats.some((f) => /epub/i.test(f));
    const hasPdf = formats.some((f) => /pdf/i.test(f));
    if (!hasEpub && !hasPdf) continue;

    const author = Array.isArray(doc.creator)
      ? String(doc.creator[0])
      : doc.creator
        ? String(doc.creator)
        : "";
    const description = Array.isArray(doc.description)
      ? String(doc.description[0])
      : typeof doc.description === "string"
        ? doc.description
        : undefined;
    const cleanSynopsis = description ? stripTags(description).slice(0, 600) : undefined;
    const year = doc.year ? parseInt(String(doc.year), 10) : undefined;
    const identifier = String(doc.identifier);

    books.push({
      id: `ia-${identifier}`,
      title,
      author: decodeHtml(author).slice(0, 90),
      source: "Internet Archive",
      format: hasEpub && hasPdf ? "EPUB, PDF" : hasEpub ? "EPUB" : "PDF",
      preferredExt: hasEpub ? "epub" : "pdf",
      resolveUrl: `https://archive.org/details/${encodeURIComponent(identifier)}`,
      coverUrl: `https://archive.org/services/img/${encodeURIComponent(identifier)}`,
      synopsis: cleanSynopsis && cleanSynopsis.length > 30 ? cleanSynopsis : undefined,
      year: Number.isFinite(year) ? year : undefined,
      subjects: Array.isArray(doc.subject) ? doc.subject.slice(0, 5).map(String) : undefined,
      popularity: typeof doc.downloads === "number" ? doc.downloads : 0,
      language: "PT",
    });
  }
  return books;
}

async function searchScieloLivrosSource(query: string, page = 1): Promise<DiscoverBook[]> {
  const url = `https://books.scielo.org/wp-json/wp/v2/posts?per_page=10&page=${page}&search=${encodeURIComponent(
    query
  )}`;
  const data = await fetchJson(url, 4500);
  if (!Array.isArray(data)) return [];

  const books: DiscoverBook[] = [];
  for (const post of data) {
    const title = post?.title?.rendered ? cleanBookTitle(stripTags(String(post.title.rendered))) : "";
    const link = typeof post?.link === "string" ? post.link.trim() : "";
    if (!title || !link || !/books\.scielo\.org\/id\//i.test(link)) continue;
    const idCodeMatch = /\/id\/([a-z0-9]+)/i.exec(link);
    const idCode = idCodeMatch?.[1];
    if (!idCode) continue;

    const rawContent = typeof post?.content?.rendered === "string" ? post.content.rendered : "";
    const excerpt = post?.excerpt?.rendered ? stripTags(String(post.excerpt.rendered)).slice(0, 400) : "";
    const safeLink = link.replace(/^http:\/\//i, "https://");

    const epubMatch = /href="([^"]+\.epub)"/i.exec(rawContent);
    const pdfMatch = /href="([^"]+\.pdf)"/i.exec(rawContent);
    const toAbs = (u?: string) => {
      if (!u) return undefined;
      if (u.startsWith("http")) return u.replace(/^http:\/\//i, "https://");
      return `https://books.scielo.org${u.startsWith("/") ? "" : "/"}${u}`;
    };

    const epubUrl = toAbs(epubMatch?.[1]);
    const pdfUrl = toAbs(pdfMatch?.[1]);

    // Extract author if present inside content
    const authorMatch = /(?:Autores?|Organizadores?|Author)[:\s]*<[^>]*>([^<]+)</i.exec(rawContent);
    const author = authorMatch?.[1] ? stripTags(authorMatch[1]).slice(0, 90) : "";

    books.push({
      id: `scielo-${idCode}`,
      title,
      author,
      source: "SciELO Livros",
      format: epubUrl && pdfUrl ? "EPUB, PDF" : epubUrl ? "EPUB" : "PDF",
      preferredExt: epubUrl ? "epub" : "pdf",
      downloadUrl: epubUrl || pdfUrl,
      epubUrl,
      pdfUrl,
      resolveUrl: safeLink,
      coverUrl: `https://books.scielo.org/id/${idCode}/cover/cover_thumbnail.jpeg`,
      synopsis: excerpt && excerpt.length > 35 ? excerpt : undefined,
      popularity: 120,
      language: "PT",
    });
  }
  return books;
}

async function searchBrasilianaUspSource(query: string): Promise<DiscoverBook[]> {
  const url = `https://digital.bbm.usp.br/simple-search?query=${encodeURIComponent(query)}&rpp=10`;
  const html = await fetchText(url, 4500, { Accept: "text/html,application/xhtml+xml" });
  if (!html) return [];

  const books: DiscoverBook[] = [];
  const seenHandles = new Set<string>();
  const rowRegex = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
  let match: RegExpExecArray | null;

  while ((match = rowRegex.exec(html)) !== null && books.length < 10) {
    const row = match[1];
    const linkMatch = /href="(\/handle\/bbm\/\d+)"[^>]*>([\s\S]*?)<\/a>/i.exec(row);
    if (!linkMatch?.[1] || !linkMatch?.[2]) continue;
    const handle = linkMatch[1];
    if (seenHandles.has(handle)) continue;
    seenHandles.add(handle);

    const title = cleanBookTitle(stripTags(linkMatch[2]));
    if (!title || title.length < 2) continue;

    // Look for author & year inside table cells
    const tds = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => stripTags(m[1]));
    const author = tds.length >= 3 ? tds[2].slice(0, 90) : "";
    const yearMatch = /\b(1[5-9]\d{2}|20[0-2]\d)\b/.exec(tds[0] || "");
    const year = yearMatch ? parseInt(yearMatch[1], 10) : undefined;

    books.push({
      id: `bbm-${handle.split("/").pop()}`,
      title,
      author,
      source: "Brasiliana USP",
      format: "PDF",
      preferredExt: "pdf",
      resolveUrl: `https://digital.bbm.usp.br${handle}`,
      year,
      popularity: 180,
      language: "PT",
    });
  }
  return books;
}

// Best-effort scrapers for Brazilian government libraries that sometimes enforce WAF/Cloudflare
async function searchDominioPublicoSource(query: string): Promise<DiscoverBook[]> {
  const url = `http://www.dominiopublico.gov.br/pesquisa/PesquisaObraForm.do?select_action=&co_autor=&no_titulo=${encodeURIComponent(
    query
  )}&co_categoria=&co_midia=2&co_idioma=1`;
  const html = await fetchText(url, 3000, { Accept: "text/html" });
  if (!html || /just a moment|cf-challenge/i.test(html)) return [];

  const books: DiscoverBook[] = [];
  const rowRegex = /DetalheObraForm\.do\?select_action=&amp;co_obra=(\d+)[^>]*>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = rowRegex.exec(html)) !== null && books.length < 10) {
    const id = match[1];
    const title = cleanBookTitle(stripTags(match[2]));
    if (!title) continue;
    books.push({
      id: `dp-${id}`,
      title,
      author: "",
      source: "Domínio Público",
      format: "PDF",
      preferredExt: "pdf",
      resolveUrl: `http://www.dominiopublico.gov.br/pesquisa/DetalheObraForm.do?select_action=&co_obra=${id}`,
      popularity: 160,
      language: "PT",
    });
  }
  return books;
}

async function searchBibliotecaNacionalSource(query: string): Promise<DiscoverBook[]> {
  const url = `https://bndigital.bn.gov.br/wp-json/wp/v2/posts?per_page=8&search=${encodeURIComponent(query)}`;
  const data = await fetchJson(url, 2800);
  if (!Array.isArray(data)) return [];
  const books: DiscoverBook[] = [];
  for (const post of data) {
    const content = String(post?.content?.rendered || "");
    const pdfMatch = /href="(https?:\/\/[^"]*objdigital\.bn\.br[^"]*\.pdf)"/i.exec(content);
    if (!pdfMatch?.[1]) continue;
    const title = cleanBookTitle(stripTags(String(post?.title?.rendered || "")));
    if (!title) continue;
    books.push({
      id: `bn-${post.id}`,
      title,
      author: "",
      source: "Biblioteca Nacional",
      format: "PDF",
      preferredExt: "pdf",
      downloadUrl: pdfMatch[1],
      pdfUrl: pdfMatch[1],
      popularity: 130,
      language: "PT",
    });
  }
  return books;
}

async function searchCamaraSource(query: string): Promise<DiscoverBook[]> {
  const url = `https://bd.camara.leg.br/bd/server/api/discover/search/objects?query=${encodeURIComponent(query)}&size=8`;
  const data = await fetchJson(url, 2800);
  const objs: any[] = data?._embedded?.searchResult?._embedded?.objects || [];
  const books: DiscoverBook[] = [];
  for (const o of objs) {
    const item = o?._embedded?.indexableObject;
    if (!item?.id || !item?.name) continue;
    const title = cleanBookTitle(String(item.name));
    const author = item?.metadata?.["dc.contributor.author"]?.[0]?.value || "";
    const handle = item?.handle;
    if (!handle) continue;
    books.push({
      id: `camara-${item.id}`,
      title,
      author: String(author).slice(0, 90),
      source: "Edições Câmara",
      format: "PDF",
      preferredExt: "pdf",
      resolveUrl: `https://bd.camara.leg.br/bd/handle/${handle}`,
      popularity: 110,
      language: "PT",
    });
  }
  return books;
}

async function searchSenadoSource(query: string): Promise<DiscoverBook[]> {
  const url = `https://www2.senado.leg.br/bdsf/rest/items/find-by-metadata-field`;
  const html = await fetchText(
    `https://www2.senado.leg.br/bdsf/simple-search?query=${encodeURIComponent(query)}&rpp=8`,
    2800,
    { Accept: "text/html" }
  );
  if (!html || /verificação de segurança|captcha|cf-challenge/i.test(html)) return [];
  const books: DiscoverBook[] = [];
  const regex = /href="(\/bdsf\/handle\/id\/\d+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(html)) !== null && books.length < 8) {
    const title = cleanBookTitle(stripTags(match[2]));
    if (!title) continue;
    books.push({
      id: `senado-${match[1].split("/").pop()}`,
      title,
      author: "",
      source: "Senado",
      format: "PDF",
      preferredExt: "pdf",
      resolveUrl: `https://www2.senado.leg.br${match[1]}`,
      popularity: 110,
      language: "PT",
    });
  }
  void url;
  return books;
}

export async function searchSingleSource(source: DiscoverSourceName, query: string): Promise<DiscoverBook[]> {
  const normQ = normalizeText(query);
  if (!normQ) return [];
  const cacheKey = `${source}|${normQ}`;
  const cached = getLru(sourceSearchCache, cacheKey);
  if (cached) return cached;

  let results: DiscoverBook[] = [];
  switch (source) {
    case "Nossa Biblioteca":
      results = await searchNossaBibliotecaSource(query);
      break;
    case "Project Gutenberg":
      results = await searchGutenbergSource(query);
      break;
    case "Wikisource":
      results = await searchWikisourceSource(query);
      break;
    case "Domínio Público":
      results = await searchDominioPublicoSource(query);
      break;
    case "Brasiliana USP":
      results = await searchBrasilianaUspSource(query);
      break;
    case "Biblioteca Nacional":
      results = await searchBibliotecaNacionalSource(query);
      break;
    case "SciELO Livros":
      results = await searchScieloLivrosSource(query);
      break;
    case "Edições Câmara":
      results = await searchCamaraSource(query);
      break;
    case "Senado":
      results = await searchSenadoSource(query);
      break;
    case "Internet Archive":
      results = await searchInternetArchiveSource(query, "downloads", 1, 18);
      break;
  }

  // Sort Nossa Biblioteca always first
  const filtered = results.filter((b) => b.title && (b.downloadUrl || b.resolveUrl));
  setLru(sourceSearchCache, cacheKey, filtered, SEARCH_TTL_MS, 250);
  return filtered;
}

// ---- Deduplication & Priority Sorting ----
export function dedupeBooks(items: DiscoverBook[]): DiscoverBook[] {
  const bestByKey = new Map<string, DiscoverBook>();

  const rankItem = (b: DiscoverBook): number => {
    let score = 0;
    if (b.source === "Nossa Biblioteca" || b.isTelegramPriority) score += 10000;
    if (b.preferredExt === "epub" || b.epubUrl) score += 500;
    if (b.coverUrl) score += 200;
    if (b.downloadUrl) score += 150;
    if (b.synopsis) score += 80;
    if (b.author) score += 40;
    score += Math.min(300, Math.round((b.popularity || 0) / 50));
    return score;
  };

  for (const item of items) {
    const tKey = normalizeText(item.title).slice(0, 60);
    if (!tKey) continue;
    const aKey = normalizeText(item.author).split(" ").slice(-1)[0] || "";
    const key = `${tKey}|${aKey}`;
    const existing = bestByKey.get(key);
    if (!existing || rankItem(item) > rankItem(existing)) {
      // Preserve cover/synopsis from the discarded duplicate if missing on the winner
      const merged: DiscoverBook = existing
        ? {
            ...item,
            coverUrl: item.coverUrl || existing.coverUrl,
            synopsis: item.synopsis || existing.synopsis,
            author: item.author || existing.author,
          }
        : item;
      bestByKey.set(key, merged);
    } else if (existing) {
      if (!existing.coverUrl && item.coverUrl) existing.coverUrl = item.coverUrl;
      if (!existing.synopsis && item.synopsis) existing.synopsis = item.synopsis;
      if (!existing.author && item.author) existing.author = item.author;
    }
  }

  return Array.from(bestByKey.values());
}

export function sortWithPriority(items: DiscoverBook[], query?: string): DiscoverBook[] {
  const normQ = query ? normalizeText(query) : "";
  const tokens = normQ ? normQ.split(" ").filter((t) => t.length >= 2) : [];

  const score = (b: DiscoverBook): number => {
    let s = 0;
    // Nossa Biblioteca ALWAYS first
    if (b.source === "Nossa Biblioteca" || b.isTelegramPriority) s += 100000;

    if (normQ) {
      const nt = normalizeText(b.title);
      const na = normalizeText(b.author);
      if (nt === normQ) s += 5000;
      else if (nt.includes(normQ)) s += 2500;
      else if (na.includes(normQ)) s += 1800;
      const hits = tokens.filter((t) => nt.includes(t) || na.includes(t)).length;
      s += hits * 400;
    }

    if (b.coverUrl) s += 300;
    if (b.preferredExt === "epub" || b.epubUrl) s += 220;
    if (b.downloadUrl) s += 150;
    if (isLikelyPortugueseText(`${b.title} ${b.author}`)) s += 80;
    s += Math.min(250, Math.round((b.popularity || 0) / 40));
    return s;
  };

  return [...items].sort((a, b) => score(b) - score(a));
}

export async function searchAllSources(query: string, sourceFilter?: string): Promise<DiscoverBook[]> {
  if (sourceFilter && sourceFilter !== "Todos") {
    const match = DISCOVER_SOURCES.find((s) => s.toLowerCase() === sourceFilter.toLowerCase());
    if (match) {
      return sortWithPriority(await searchSingleSource(match, query), query);
    }
  }
  const settled = await Promise.allSettled(
    DISCOVER_SOURCES.map((s) => searchSingleSource(s, query))
  );
  const all: DiscoverBook[] = [];
  for (const s of settled) {
    if (s.status === "fulfilled") all.push(...s.value);
  }
  return sortWithPriority(dedupeBooks(all), query);
}

// ---- Genre / Mode Feeds ----
export async function fetchGenreFeed(
  slug: string,
  offset = 0,
  limit = 12,
  mode: "recomendados" | "mais_lidos" | "novidades" = "recomendados"
): Promise<{ books: DiscoverBook[]; hasMore: boolean; label: string }> {
  const genre = DISCOVER_GENRES.find((g) => g.slug === slug);
  const page = Math.floor(offset / Math.max(1, limit)) + 1;
  const cacheKey = `genre|${slug}|${mode}|${page}`;
  const cached = getLru(genreCache, cacheKey);
  if (cached) {
    return {
      books: cached.slice(0, limit),
      hasMore: cached.length >= limit,
      label: genre?.label || slug,
    };
  }

  const label = genre?.label || "Populares";
  let pool: DiscoverBook[] = [];

  if (!genre || slug === "para_voce" || slug === "populares") {
    const iaSort = mode === "novidades" ? "date" : "downloads";
    const gutSort = mode === "novidades" ? "descending" : "popular";
    const [tg, pg, ia] = await Promise.allSettled([
      getTelegramRecentBooks(20).then((items) =>
        items.map((item) => ({
          id: item.id,
          title: cleanBookTitle(item.title),
          author: item.author || "",
          source: "Nossa Biblioteca" as DiscoverSourceName,
          format: item.format,
          preferredExt: item.preferredExt,
          downloadUrl: item.downloadUrl,
          coverUrl: item.coverUrl,
          sizeLabel: item.sizeLabel,
          language: "PT" as const,
          isTelegramPriority: true,
          popularity: 100000,
        }))
      ),
      browseGutenberg(undefined, page, gutSort),
      searchInternetArchiveSource(
        mode === "novidades" ? "brasil literatura" : "literatura brasileira romance",
        iaSort,
        page,
        14
      ),
    ]);
    if (tg.status === "fulfilled") pool.push(...tg.value);
    if (pg.status === "fulfilled") pool.push(...pg.value);
    if (ia.status === "fulfilled") pool.push(...ia.value);
  } else {
    const qIdx = (page - 1) % genre.queries.length;
    const primaryQuery = genre.queries[qIdx];
    const iaSort = mode === "novidades" ? "date" : "downloads";

    const tasks: Promise<DiscoverBook[]>[] = [
      searchNossaBibliotecaSource(primaryQuery),
      browseGutenberg(genre.gutendexTopic, page, mode === "novidades" ? "descending" : "popular"),
      searchInternetArchiveSource(primaryQuery, iaSort, page, 12),
    ];

    if (["historia_brasil", "ciencia", "filosofia"].includes(slug)) {
      tasks.push(searchScieloLivrosSource(primaryQuery, page));
    }

    // Soft cap so slow external hosts never hold up the carousel row
    const settled = await Promise.allSettled(
      tasks.map((p) =>
        Promise.race([
          p,
          new Promise<DiscoverBook[]>((resolve) => setTimeout(() => resolve([]), 2600)),
        ])
      )
    );
    for (const s of settled) {
      if (s.status === "fulfilled") pool.push(...s.value);
    }
  }

  // Dedupe & prefer Nossa Biblioteca first, then covers & EPUBs
  const sorted = sortWithPriority(dedupeBooks(pool));
  setLru(genreCache, cacheKey, sorted, GENRE_TTL_MS, 160);

  return {
    books: sorted.slice(0, limit),
    hasMore: sorted.length >= Math.min(limit, 8),
    label,
  };
}

// ---- Personalized Recommendations ----
const STOP_WORDS = new Set([
  "para", "com", "sem", "uma", "uns", "umas", "dos", "das", "por", "sobre",
  "como", "entre", "mais", "menos", "livro", "volume", "edicao", "obra",
  "parte", "cap", "capitulo", "traducao", "original", "completo", "autor",
  "desconhecido", "geral", "estudos", "trabalho", "ficcao", "pdf", "epub", "txt",
]);

function extractTasteKeywords(library: Array<{ title?: string; author?: string; collection?: string; synopsis?: string }>): string[] {
  const authorCounts = new Map<string, number>();
  const wordCounts = new Map<string, number>();

  for (const b of library.slice(0, 20)) {
    const author = typeof b.author === "string" ? b.author.trim() : "";
    if (author && author.length >= 4 && !/desconhecido|dom[ií]nio|acervo|pdf|epub/i.test(author)) {
      authorCounts.set(author, (authorCounts.get(author) || 0) + 3);
    }
    const text = `${b.title || ""} ${b.collection || ""} ${(b.synopsis || "").slice(0, 120)}`;
    for (const token of normalizeText(text).split(" ")) {
      if (token.length >= 5 && !STOP_WORDS.has(token) && !/^\d+$/.test(token)) {
        wordCounts.set(token, (wordCounts.get(token) || 0) + 1);
      }
    }
  }

  const topAuthors = [...authorCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map((e) => e[0]);
  const topWords = [...wordCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map((e) => e[0]);
  return [...topAuthors, ...topWords];
}

export async function fetchPersonalizedRecommendations(
  library: Array<{ title?: string; author?: string; collection?: string; synopsis?: string }>,
  offset = 0,
  limit = 14
): Promise<{ books: DiscoverBook[]; hasMore: boolean; personalized: boolean }> {
  const existingTitles = new Set(
    library.map((b) => normalizeText(b.title || "")).filter(Boolean)
  );
  const keywords = extractTasteKeywords(library);

  if (keywords.length === 0) {
    const popular = await fetchGenreFeed("populares", offset, limit, "mais_lidos");
    return { books: popular.books, hasMore: popular.hasMore, personalized: false };
  }

  const pageIdx = Math.floor(offset / Math.max(1, limit));
  const pickedKeywords = [
    keywords[pageIdx % keywords.length],
    keywords[(pageIdx + 1) % keywords.length],
  ].filter((v, i, arr) => v && arr.indexOf(v) === i);

  const settled = await Promise.allSettled([
    ...pickedKeywords.flatMap((kw) => [
      searchNossaBibliotecaSource(kw),
      searchGutenbergSource(kw),
      searchInternetArchiveSource(kw, "downloads", 1, 10),
    ]),
    pageIdx === 0 ? browseGutenberg(undefined, 1, "popular") : Promise.resolve([]),
  ]);

  const pool: DiscoverBook[] = [];
  for (const s of settled) {
    if (s.status === "fulfilled") pool.push(...s.value);
  }

  // Exclude books already in the user's library
  const filtered = dedupeBooks(pool).filter((b) => {
    const nt = normalizeText(b.title);
    if (!nt) return false;
    if (existingTitles.has(nt)) return false;
    for (const ex of existingTitles) {
      if (ex.length >= 6 && (nt.includes(ex) || ex.includes(nt))) return false;
    }
    return true;
  });

  const sorted = sortWithPriority(filtered);
  return {
    books: sorted.slice(0, limit),
    hasMore: sorted.length >= Math.min(limit, 8),
    personalized: true,
  };
}

// ---- Lazy Detail & Direct Download Resolution ----
export async function resolveDiscoverDetail(
  source: string,
  resolveUrl?: string
): Promise<Partial<DiscoverBook>> {
  if (!resolveUrl) return {};
  const cacheKey = `${source}|${resolveUrl}`;
  const cached = getLru(detailCache, cacheKey);
  if (cached) return cached;

  const result: Partial<DiscoverBook> = {};

  try {
    if (source === "Project Gutenberg" || /gutenberg\.org\/ebooks\/\d+/i.test(resolveUrl)) {
      const m = /ebooks\/(\d+)/i.exec(resolveUrl);
      if (m?.[1]) {
        const id = m[1];
        result.epubUrl = `https://www.gutenberg.org/ebooks/${id}.epub.images`;
        result.downloadUrl = result.epubUrl;
        result.preferredExt = "epub";
        result.coverUrl = `https://www.gutenberg.org/cache/epub/${id}/pg${id}.cover.medium.jpg`;
        const gx = await fetchJson(`https://gutendex.com/books/${id}`, 3500);
        if (Array.isArray(gx?.summaries) && gx.summaries[0]) {
          result.synopsis = String(gx.summaries[0])
            .replace(/\s*\(This is an automatically generated summary\.\)\s*/gi, "")
            .trim();
        }
        if (Array.isArray(gx?.authors) && gx.authors[0]?.name) {
          result.author = formatGutenbergAuthor(String(gx.authors[0].name));
        }
      }
    } else if (source === "Internet Archive" || /archive\.org\/(?:details|download)\//i.test(resolveUrl)) {
      const m = /\/(?:details|download)\/([^/?#]+)/i.exec(resolveUrl);
      if (m?.[1]) {
        const identifier = decodeURIComponent(m[1]);
        const meta = await fetchJson(`https://archive.org/metadata/${encodeURIComponent(identifier)}`, 5000);
        const files: Array<{ name?: string; size?: string; private?: string }> = Array.isArray(meta?.files)
          ? meta.files
          : [];
        const usable = (f: { name?: string; private?: string }) =>
          Boolean(f?.name && f.private !== "true" && !/_meta\.xml$|_files\.xml$|\.sqlite$/i.test(f.name));
        const epubFile = files.find((f) => usable(f) && f.name!.toLowerCase().endsWith(".epub"));
        const pdfFile =
          files.find((f) => usable(f) && f.name!.toLowerCase().endsWith(".pdf") && !/_bw\.pdf$/i.test(f.name!)) ||
          files.find((f) => usable(f) && f.name!.toLowerCase().endsWith(".pdf"));

        if (epubFile?.name) {
          result.epubUrl = `https://archive.org/download/${encodeURIComponent(identifier)}/${encodeURIComponent(epubFile.name)}`;
        }
        if (pdfFile?.name) {
          result.pdfUrl = `https://archive.org/download/${encodeURIComponent(identifier)}/${encodeURIComponent(pdfFile.name)}`;
        }
        result.downloadUrl = result.epubUrl || result.pdfUrl;
        result.preferredExt = result.epubUrl ? "epub" : "pdf";
        if (result.epubUrl && result.pdfUrl) result.format = "EPUB, PDF";
        else if (result.epubUrl) result.format = "EPUB";
        else if (result.pdfUrl) result.format = "PDF";

        const rawDesc = meta?.metadata?.description;
        const desc = Array.isArray(rawDesc) ? rawDesc[0] : rawDesc;
        if (typeof desc === "string" && desc.trim().length > 25) {
          result.synopsis = stripTags(desc).slice(0, 700);
        }
        const pickedSize = Number((epubFile || pdfFile)?.size || 0);
        if (pickedSize > 0) {
          result.sizeLabel = pickedSize < 1024 * 1024
            ? `${Math.round(pickedSize / 1024)} KB`
            : `${(pickedSize / (1024 * 1024)).toFixed(1).replace(".", ",")} MB`;
        }
      }
    } else if (source === "SciELO Livros" || /books\.scielo\.org\/id\//i.test(resolveUrl)) {
      const html = await fetchText(resolveUrl, 4500, { Accept: "text/html" });
      if (html) {
        const epubMatch = /href="([^"]+\.epub)"/i.exec(html);
        const pdfMatch = /href="([^"]+\.pdf)"/i.exec(html);
        const toAbs = (u?: string) =>
          u ? (u.startsWith("http") ? u.replace(/^http:\/\//i, "https://") : `https://books.scielo.org${u.startsWith("/") ? "" : "/"}${u}`) : undefined;
        result.epubUrl = toAbs(epubMatch?.[1]);
        result.pdfUrl = toAbs(pdfMatch?.[1]);
        result.downloadUrl = result.epubUrl || result.pdfUrl;
        result.preferredExt = result.epubUrl ? "epub" : "pdf";
        const ogDesc = /<meta[^>]+(?:name="description"|property="og:description")[^>]+content="([^"]+)"/i.exec(html);
        if (ogDesc?.[1]) result.synopsis = decodeHtml(ogDesc[1]).slice(0, 700);
        const coverMatch = /<meta[^>]+property="og:image"[^>]+content="([^"]+)"/i.exec(html);
        if (coverMatch?.[1]) result.coverUrl = toAbs(coverMatch[1]);
      }
    } else if (source === "Brasiliana USP" || /digital\.bbm\.usp\.br\/handle\//i.test(resolveUrl)) {
      const html = await fetchText(resolveUrl, 4500, { Accept: "text/html" });
      if (html) {
        const pdfMatch = /href="(\/bitstream\/[^"]+\.pdf[^"]*)"/i.exec(html);
        if (pdfMatch?.[1]) {
          result.pdfUrl = `https://digital.bbm.usp.br${decodeHtml(pdfMatch[1])}`;
          result.downloadUrl = result.pdfUrl;
          result.preferredExt = "pdf";
        }
        const metaDesc = /<meta[^>]+name="DCTERMS\.abstract"[^>]+content="([^"]+)"/i.exec(html);
        if (metaDesc?.[1]) result.synopsis = decodeHtml(metaDesc[1]).slice(0, 700);
        const imgMatch = /<img[^>]+src="(\/bitstream\/[^"]+\.(?:jpg|jpeg|png)[^"]*)"/i.exec(html);
        if (imgMatch?.[1]) result.coverUrl = `https://digital.bbm.usp.br${decodeHtml(imgMatch[1])}`;
      }
    } else if (/dominiopublico\.gov\.br/i.test(resolveUrl)) {
      const html = await fetchText(resolveUrl, 3500);
      if (html) {
        const pdfMatch = /href="([^"]*DownloadTexto[^"]*\.pdf[^"]*)"/i.exec(html);
        if (pdfMatch?.[1]) {
          result.pdfUrl = new URL(decodeHtml(pdfMatch[1]), "http://www.dominiopublico.gov.br").toString();
          result.downloadUrl = result.pdfUrl;
          result.preferredExt = "pdf";
        }
      }
    } else if (/bd\.camara\.leg\.br/i.test(resolveUrl) || /www2\.senado\.leg\.br/i.test(resolveUrl)) {
      const html = await fetchText(resolveUrl, 3500);
      if (html) {
        const pdfMatch = /href="([^"]*\.pdf[^"]*)"/i.exec(html);
        if (pdfMatch?.[1]) {
          result.pdfUrl = new URL(decodeHtml(pdfMatch[1]), resolveUrl).toString();
          result.downloadUrl = result.pdfUrl;
          result.preferredExt = "pdf";
        }
      }
    }
  } catch {
    // Ignore transient resolver error
  }

  setLru(detailCache, cacheKey, result, DETAIL_TTL_MS, 250);
  return result;
}

// ---- Free Portuguese Dictionary (Wiktionary PT) ----
export interface DictionaryResult {
  word: string;
  lemma?: string;
  partOfSpeech?: string;
  definition: string;
}

const PT_POS_REGEX = /^==\s*(Substantivo|Verbo|Adjetivo|Adv[eé]rbio|Pronome|Preposi[cç][aã]o|Conjun[cç][aã]o|Interjei[cç][aã]o|Numeral|Artigo|Forma verbal|Forma de substantivo|Forma de adjetivo)\s*==$/i;

function parseWiktionaryExtract(title: string, extract: string): DictionaryResult | null {
  if (!extract || !extract.trim()) return null;
  // Isolate the Portuguese section if present
  const ptStart = extract.search(/^=\s*Portugu[eê]s\s*=/im);
  const section = ptStart >= 0 ? extract.slice(ptStart) : extract;
  const nextLang = section.slice(1).search(/\n=\s*[^=\n]+?\s*=\s*\n/);
  const ptBlock = nextLang >= 0 ? section.slice(0, nextLang + 1) : section;

  const lines = ptBlock.split(/\r?\n/).map((l) => l.trim());
  let partOfSpeech: string | undefined;
  let inDefinitionSection = false;
  let definition = "";

  for (const line of lines) {
    if (!line) continue;
    if (/^===\s*/.test(line)) {
      if (/pron[uú]ncia|etimologia|sin[oô]nimo|ant[oô]nimo|traduc|express|liga[cç]|ver também|refer[eê]ncia|anagrama|flex[aã]o|conjuga/i.test(line)) {
        inDefinitionSection = false;
      }
      continue;
    }
    const posMatch = PT_POS_REGEX.exec(line);
    if (posMatch) {
      partOfSpeech = posMatch[1]
        .replace(/^Forma de\s+/i, "")
        .replace(/^Forma verbal$/i, "Verbo")
        .trim();
      inDefinitionSection = true;
      continue;
    }
    if (/^==\s*/.test(line)) {
      inDefinitionSection = false;
      continue;
    }
    if (!inDefinitionSection) continue;

    // Skip pronunciation/gender/syllable header line (e.g., "li.vro, masculino", "li.vros, masculino plural", "cor.ren.do")
    if (
      /^[a-zà-üç·.\-']{1,45}(?:,\s*(?:masculino|feminino|comum|singular|plural|invariável|transitivo|intransitivo|pronominal|sobrecomum|epiceno|uniforme|biforme|de\s+dois\s+gêneros)(?:\s+(?:singular|plural))?)*$/i.test(
        line
      ) &&
      (line.includes(".") || line.includes("·") || line.includes(","))
    ) {
      continue;
    }
    // Also skip bare morphology lines without a real definition
    if (/^(?:masculino|feminino|plural|singular|ger[uú]ndio|partic[ií]pio|invari[aá]vel)\b/i.test(line) && line.length < 35) {
      continue;
    }
    if (line.length < 8) continue;
    // Skip pure usage examples starting with quote marks or ending with parenthetical attribution
    if (/^[“"']/.test(line) && !definition) continue;

    definition = line
      .replace(/^[\d#*\-•]+\s*[.)]?\s*/, "")
      .replace(/\s+/g, " ")
      .trim();

    if (definition.length >= 8) break;
  }

  if (!definition) return null;
  if (definition.length > 220) {
    definition = definition.slice(0, 217).replace(/\s+\S*$/, "") + "…";
  }

  return {
    word: title,
    partOfSpeech,
    definition,
  };
}

function generatePortugueseLemmaCandidates(rawWord: string): string[] {
  const w = rawWord.toLowerCase();
  const candidates: string[] = [];
  const add = (c: string) => {
    if (c && c.length >= 2 && c !== w && !candidates.includes(c)) {
      candidates.push(c);
    }
  };

  // Plurals
  if (w.endsWith("ões")) add(w.slice(0, -3) + "ão");
  if (w.endsWith("ães")) add(w.slice(0, -3) + "ão");
  if (w.endsWith("ãos")) add(w.slice(0, -1));
  if (w.endsWith("ns")) add(w.slice(0, -2) + "m");
  if (w.endsWith("ais")) add(w.slice(0, -3) + "al");
  if (w.endsWith("eis")) add(w.slice(0, -3) + "el");
  if (w.endsWith("éis")) add(w.slice(0, -3) + "el");
  if (w.endsWith("óis")) add(w.slice(0, -3) + "ol");
  if (w.endsWith("uis")) add(w.slice(0, -3) + "ul");
  if (w.endsWith("zes") || w.endsWith("ses") || w.endsWith("res")) add(w.slice(0, -2));
  if (w.endsWith("s") && w.length > 3) add(w.slice(0, -1));

  // Feminine / diminutive / adverb
  if (w.endsWith("mente") && w.length > 7) {
    const stem = w.slice(0, -5);
    add(stem);
    if (stem.endsWith("a")) add(stem.slice(0, -1) + "o");
  }
  if (w.endsWith("a") && w.length > 3) add(w.slice(0, -1) + "o");
  if (w.endsWith("inha") || w.endsWith("inho")) {
    add(w.slice(0, -4) + "o");
    add(w.slice(0, -4) + "a");
  }

  // Common verb inflections -> infinitive
  const verbSuffixes: Array<[string, string[]]> = [
    ["ando", ["ar"]],
    ["endo", ["er"]],
    ["indo", ["ir"]],
    ["aram", ["ar"]],
    ["eram", ["er"]],
    ["iram", ["ir"]],
    ["avam", ["ar"]],
    ["iam", ["er", "ir"]],
    ["ava", ["ar"]],
    ["ia", ["er", "ir"]],
    ["ado", ["ar"]],
    ["ada", ["ar"]],
    ["ados", ["ar"]],
    ["adas", ["ar"]],
    ["ido", ["er", "ir"]],
    ["ida", ["er", "ir"]],
    ["idos", ["er", "ir"]],
    ["idas", ["er", "ir"]],
    ["arei", ["ar"]],
    ["erei", ["er"]],
    ["irei", ["ir"]],
    ["aria", ["ar"]],
    ["eria", ["er"]],
    ["iria", ["ir"]],
    ["sse", ["r"]],
    ["ou", ["ar"]],
    ["eu", ["er"]],
    ["iu", ["ir"]],
    ["am", ["ar"]],
    ["em", ["er", "ir"]],
    ["o", ["ar", "er", "ir"]],
    ["a", ["ar", "er"]],
    ["e", ["er", "ir", "ar"]],
  ];
  for (const [suffix, replacements] of verbSuffixes) {
    if (w.endsWith(suffix) && w.length - suffix.length >= 2) {
      const stem = w.slice(0, -suffix.length);
      for (const rep of replacements) {
        add(stem + rep);
      }
    }
  }

  return candidates.slice(0, 8);
}

async function queryWiktionaryTitle(word: string): Promise<DictionaryResult | null> {
  const url = `https://pt.wiktionary.org/w/api.php?action=query&titles=${encodeURIComponent(
    word
  )}&prop=extracts&explaintext=1&redirects=1&format=json`;
  const data = await fetchJson(url, 3200);
  const pages = data?.query?.pages;
  if (!pages || typeof pages !== "object") return null;
  for (const page of Object.values<any>(pages)) {
    if (!page || page.missing !== undefined || typeof page.extract !== "string") continue;
    const parsed = parseWiktionaryExtract(String(page.title || word), page.extract);
    if (parsed) return parsed;
  }
  return null;
}

export async function definePortugueseWord(rawWord: string): Promise<DictionaryResult | null> {
  const cleaned = rawWord
    .trim()
    .replace(/^[^\p{L}]+|[^\p{L}]+$/gu, "")
    .slice(0, 48);
  if (!cleaned || cleaned.length < 2 || /\s/.test(cleaned)) return null;

  const key = cleaned.toLowerCase();
  const cached = getLru(dictCache, key);
  if (cached !== undefined) return cached;

  // 1. Direct lookup
  let result = await queryWiktionaryTitle(key);

  // If Wiktionary only points to a base form (e.g. "plural de livro", "flexão do verbo amar")
  if (result) {
    const refMatch = /(?:plural|feminino|masculino|ger[uú]ndio|partic[ií]pio|flex[aã]o|forma(?:\s+conjugada)?)\s+(?:de|do|da)(?:\s+verbo)?\s+([\p{L}-]+)/iu.exec(
      result.definition
    );
    if (refMatch?.[1]) {
      const lemmaWord = refMatch[1].toLowerCase().replace(/[.,;:!?)]+$/, "");
      if (lemmaWord && lemmaWord !== key && lemmaWord.length >= 2) {
        const lemmaDef = await queryWiktionaryTitle(lemmaWord);
        if (lemmaDef) {
          result = { ...lemmaDef, word: cleaned, lemma: lemmaWord };
        }
      }
    }
  }

  // 2. Lemma / inflection fallback
  if (!result) {
    const candidates = generatePortugueseLemmaCandidates(key);
    for (const candidate of candidates) {
      const found = await queryWiktionaryTitle(candidate);
      if (found) {
        result = { ...found, word: cleaned, lemma: candidate };
        break;
      }
    }
  }

  setLru(dictCache, key, result, DICT_TTL_MS, 1000);
  return result;
}
