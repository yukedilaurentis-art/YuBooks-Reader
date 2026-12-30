// Direct CORS-friendly API calls used when YuBooks runs as a standalone
// native app (Capacitor iOS/Android) without a local Node backend.

export interface DirectBookResult {
  id: string;
  title: string;
  author: string;
  format: string;
  source: string;
  url: string;
  downloadUrl?: string;
  downloadExt?: string;
  coverUrl?: string;
  year?: number;
  language?: string;
  directAccess?: boolean;
}

export interface DirectBookSummary {
  summary: string | null;
  title?: string;
  subtitle?: string;
  source?: string;
}

function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

async function fetchJsonWithTimeout(url: string, timeoutMs: number): Promise<any | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function scoreBookResult(item: DirectBookResult, normQuery: string): number {
  let score = 0;
  const normTitle = normalizeText(item.title);
  const normAuthor = normalizeText(item.author);

  if (normTitle === normQuery) score += 120;
  else if (normTitle.includes(normQuery)) score += 70;
  else {
    const tokens = normQuery.split(/\s+/).filter((t) => t.length >= 2);
    const hits = tokens.filter((t) => normTitle.includes(t) || normAuthor.includes(t)).length;
    score += hits * 15;
  }

  if (item.source === 'Ocean of PDF') score += 45;
  if (item.language && item.language.toLowerCase().startsWith('pt')) score += 30;
  if (item.directAccess) score += 25;
  if (item.coverUrl) score += 15;
  if (item.year) score += 5;
  return score;
}

export async function searchBooksDirect(rawQuery: string): Promise<DirectBookResult[]> {
  const q = rawQuery.trim();
  if (q.length < 2) return [];
  const normQuery = normalizeText(q);
  const encoded = encodeURIComponent(q);
  const iaQuery = encodeURIComponent(`(${q}) AND mediatype:texts`);

  const [openLibraryData, internetArchiveData, gutendexData] = await Promise.all([
    fetchJsonWithTimeout(
      `https://openlibrary.org/search.json?q=${encoded}&limit=18&fields=key,title,author_name,first_publish_year,cover_i,ia,language,ebook_access`,
      5500
    ),
    fetchJsonWithTimeout(
      `https://archive.org/advancedsearch.php?q=${iaQuery}&fl[]=identifier,title,creator,year,language,format&rows=18&page=1&output=json`,
      5500
    ),
    fetchJsonWithTimeout(`https://gutendex.com/books/?search=${encoded}`, 4000),
  ]);

  const combined: DirectBookResult[] = [];
  const seenKeys = new Set<string>();

  const pushUnique = (item: DirectBookResult) => {
    const key = `${normalizeText(item.title)}|${normalizeText(item.author)}|${item.source}`;
    if (seenKeys.has(key) || !item.title.trim()) return;
    seenKeys.add(key);
    combined.push(item);
  };

  pushUnique({
    id: `oop-direct-${normQuery.replace(/[^a-z0-9]+/g, '-').slice(0, 40) || 'query'}`,
    title: q,
    author: 'Busca direta em oceanofpdf.com',
    format: 'PDF, EPUB',
    source: 'Ocean of PDF',
    url: `https://oceanofpdf.com/?s=${encoded}`,
    directAccess: true,
  });

  pushUnique({
    id: `tg-nb-direct-${normQuery.replace(/[^a-z0-9]+/g, '-').slice(0, 40) || 'query'}`,
    title: q,
    author: 'Grupo Telegram • NOSSA BIBLIOTECA BR',
    format: 'EPUB, PDF',
    source: 'Nossa Biblioteca BR',
    url: 'https://t.me/NOSSABIBLIOTECABR5',
    language: 'PT',
    directAccess: false,
  });

  if (Array.isArray(openLibraryData?.docs)) {
    for (let i = 0; i < openLibraryData.docs.length; i++) {
      const doc = openLibraryData.docs[i];
      if (!doc?.title) continue;
      const author =
        Array.isArray(doc.author_name) && doc.author_name.length > 0
          ? String(doc.author_name[0])
          : 'Autor Desconhecido';
      const langs: string[] = Array.isArray(doc.language) ? doc.language : [];
      const lang = langs.includes('por')
        ? 'PT'
        : langs[0]
          ? String(langs[0]).slice(0, 2).toUpperCase()
          : undefined;
      const hasArchiveId = Array.isArray(doc.ia) && doc.ia.length > 0;
      const isPublic = doc.ebook_access === 'public' || doc.ebook_access === 'borrowable';
      const url =
        isPublic && hasArchiveId
          ? `https://archive.org/details/${encodeURIComponent(String(doc.ia[0]))}`
          : doc.key
            ? `https://openlibrary.org${doc.key}`
            : `https://openlibrary.org/search?q=${encoded}`;
      const coverUrl =
        typeof doc.cover_i === 'number'
          ? `https://covers.openlibrary.org/b/id/${doc.cover_i}-M.jpg`
          : undefined;
      const workId = doc.key ? String(doc.key).replace('/works/', '') : String(i);

      pushUnique({
        id: `ol-${workId}-${i}`,
        title: String(doc.title).trim(),
        author,
        format: isPublic ? 'PDF, EPUB' : 'Catálogo / Prévia',
        source: 'Open Library',
        url,
        coverUrl,
        year: typeof doc.first_publish_year === 'number' ? doc.first_publish_year : undefined,
        language: lang,
        directAccess: isPublic,
      });
    }
  }

  if (Array.isArray(internetArchiveData?.response?.docs)) {
    for (let i = 0; i < internetArchiveData.response.docs.length; i++) {
      const doc = internetArchiveData.response.docs[i];
      if (!doc?.identifier || !doc?.title) continue;
      const titleStr = Array.isArray(doc.title) ? String(doc.title[0]) : String(doc.title);
      const creatorStr = Array.isArray(doc.creator)
        ? String(doc.creator[0])
        : doc.creator
          ? String(doc.creator)
          : 'Acervo Público';
      const formatsRaw: string[] = Array.isArray(doc.format) ? doc.format : [];
      const foundFormats: string[] = [];
      if (formatsRaw.some((f) => /pdf/i.test(f))) foundFormats.push('PDF');
      if (formatsRaw.some((f) => /epub/i.test(f))) foundFormats.push('EPUB');
      const rawLang = Array.isArray(doc.language)
        ? String(doc.language[0])
        : doc.language
          ? String(doc.language)
          : '';
      const lang = /por|portug/i.test(rawLang)
        ? 'PT'
        : rawLang
          ? rawLang.slice(0, 2).toUpperCase()
          : undefined;
      const yearNum = doc.year ? parseInt(String(doc.year), 10) : undefined;
      const identifier = encodeURIComponent(String(doc.identifier));

      pushUnique({
        id: `ia-${doc.identifier}`,
        title: titleStr.trim(),
        author: creatorStr.trim(),
        format: foundFormats.length > 0 ? foundFormats.join(', ') : 'PDF / Leitura Online',
        source: 'Internet Archive',
        url: `https://archive.org/details/${identifier}`,
        coverUrl: `https://archive.org/services/img/${identifier}`,
        year: Number.isFinite(yearNum) ? yearNum : undefined,
        language: lang,
        directAccess: foundFormats.length > 0,
      });
    }
  }

  if (Array.isArray(gutendexData?.results)) {
    for (let i = 0; i < Math.min(12, gutendexData.results.length); i++) {
      const book = gutendexData.results[i];
      if (!book?.title) continue;
      const availableFormats: string[] = [];
      const epubUrl =
        typeof book.formats?.['application/epub+zip'] === 'string'
          ? book.formats['application/epub+zip']
          : undefined;
      const pdfUrl =
        typeof book.formats?.['application/pdf'] === 'string'
          ? book.formats['application/pdf']
          : undefined;
      const txtUrl =
        typeof book.formats?.['text/plain; charset=utf-8'] === 'string'
          ? book.formats['text/plain; charset=utf-8']
          : typeof book.formats?.['text/plain'] === 'string'
            ? book.formats['text/plain']
            : typeof book.formats?.['text/plain; charset=us-ascii'] === 'string'
              ? book.formats['text/plain; charset=us-ascii']
              : undefined;

      if (epubUrl) availableFormats.push('EPUB');
      if (pdfUrl) availableFormats.push('PDF');
      if (txtUrl) availableFormats.push('TXT');

      const preferredDownloadUrl = epubUrl || pdfUrl || txtUrl;
      const preferredExt = epubUrl ? 'epub' : pdfUrl ? 'pdf' : txtUrl ? 'txt' : undefined;

      const author =
        Array.isArray(book.authors) && book.authors.length > 0
          ? String(book.authors[0].name)
          : 'Domínio Público';
      const langs: string[] = Array.isArray(book.languages) ? book.languages : [];
      const lang = langs.includes('pt')
        ? 'PT'
        : langs[0]
          ? String(langs[0]).slice(0, 2).toUpperCase()
          : undefined;

      pushUnique({
        id: `gx-${book.id}`,
        title: String(book.title).trim(),
        author,
        format: availableFormats.length > 0 ? availableFormats.join(', ') : 'EPUB, HTML',
        source: 'Project Gutenberg',
        url: `https://www.gutenberg.org/ebooks/${book.id}`,
        downloadUrl: preferredDownloadUrl,
        downloadExt: preferredExt,
        coverUrl: book.formats?.['image/jpeg'] || undefined,
        language: lang,
        directAccess: true,
      });
    }
  }

  combined.sort((a, b) => scoreBookResult(b, normQuery) - scoreBookResult(a, normQuery));
  return combined;
}

const LANGUAGE_CODE_MAP: Record<string, string> = {
  pt: 'pt',
  'pt-br': 'pt',
  portugues: 'pt',
  portuguese: 'pt',
  en: 'en',
  'en-us': 'en',
  english: 'en',
  ingles: 'en',
  es: 'es',
  espanol: 'es',
  espanhol: 'es',
  spanish: 'es',
  fr: 'fr',
  francais: 'fr',
  frances: 'fr',
  french: 'fr',
  it: 'it',
  italiano: 'it',
  italian: 'it',
  de: 'de',
  deutsch: 'de',
  alemao: 'de',
  german: 'de',
};

function resolveTargetLangCode(raw: string): string {
  const norm = normalizeText(raw || 'pt');
  return LANGUAGE_CODE_MAP[norm] || (norm.length >= 2 ? norm.slice(0, 2) : 'pt');
}

function splitTranslateChunks(text: string, maxLen = 2800): string[] {
  if (text.length <= maxLen) return [text];
  const chunks: string[] = [];
  const paragraphs = text.split(/(\n{2,})/);
  let current = '';

  const flush = () => {
    if (current) {
      chunks.push(current);
      current = '';
    }
  };

  for (const part of paragraphs) {
    if (!part) continue;
    if (current.length + part.length <= maxLen) {
      current += part;
      continue;
    }
    flush();
    if (part.length <= maxLen) {
      current = part;
      continue;
    }
    const sentences = part.split(/(?<=[.!?…])\s+/);
    let buf = '';
    for (const s of sentences) {
      if ((buf ? buf.length + 1 : 0) + s.length <= maxLen) {
        buf = buf ? `${buf} ${s}` : s;
      } else {
        if (buf) chunks.push(buf);
        if (s.length <= maxLen) {
          buf = s;
        } else {
          for (let i = 0; i < s.length; i += maxLen) {
            chunks.push(s.slice(i, i + maxLen));
          }
          buf = '';
        }
      }
    }
    if (buf) current = buf;
  }
  flush();
  return chunks.length > 0 ? chunks : [text];
}

async function callGoogleTranslateChunk(chunk: string, tl: string, signal?: AbortSignal): Promise<string> {
  if (!chunk.trim()) return chunk;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(tl)}&dt=t&q=${encodeURIComponent(chunk)}`;
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (!Array.isArray(data?.[0])) throw new Error('Resposta inválida');
    return data[0]
      .map((seg: any) => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : ''))
      .join('');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

export async function translateTextDirect(
  text: string,
  targetLanguage: string,
  signal?: AbortSignal
): Promise<string> {
  if (!text || !text.trim()) return text;
  const tl = resolveTargetLangCode(targetLanguage);
  const chunks = splitTranslateChunks(text, 2800);
  const out: string[] = [];
  for (const chunk of chunks) {
    out.push(await callGoogleTranslateChunk(chunk, tl, signal));
  }
  return out.join('');
}

function cleanSynopsisText(raw: string, maxChars = 420): string {
  let s = raw
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[*_`#>]+/g, '')
    .replace(/\(\s*ouça[^)]*\)/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

  const cutIdx = s.search(/\b(Contains:|Preceded by:|Followed by:|Source:|From Wikipedia)\b/i);
  if (cutIdx > 80) s = s.slice(0, cutIdx).trim();

  if (s.length <= maxChars) return s;
  const clipped = s.slice(0, maxChars);
  const lastPeriod = Math.max(clipped.lastIndexOf('. '), clipped.lastIndexOf('! '), clipped.lastIndexOf('? '));
  if (lastPeriod > 140) return clipped.slice(0, lastPeriod + 1).trim();
  const lastSpace = clipped.lastIndexOf(' ');
  return `${(lastSpace > 100 ? clipped.slice(0, lastSpace) : clipped).trim()}…`;
}

const TITLE_STOPWORDS_NATIVE = new Set([
  'o', 'a', 'os', 'as', 'de', 'do', 'da', 'dos', 'das', 'e', 'em', 'no', 'na', 'nos', 'nas',
  'um', 'uma', 'uns', 'umas', 'por', 'para', 'com', 'sem', 'sob', 'sobre',
  'the', 'of', 'and', 'to', 'in', 'on', 'at', 'for', 'with', 'an', 'by', 'from',
]);

function cleanAuthorNative(raw?: string): string {
  const cleaned = (raw || '').trim();
  if (!cleaned) return '';
  const norm = normalizeText(cleaned);
  if (
    !norm ||
    norm.length < 2 ||
    /^(desconhecido|autor desconhecido|anonimo|anonymous|unknown|n\/a|sem autor|diversos|varios)$/.test(norm)
  ) {
    return '';
  }
  return cleaned;
}

function stripTitleNoiseNative(raw: string): string {
  return raw
    .replace(/\s*\([^)]*(?:livro|romance|novel|book|série|serie|trilogia|pt-?br|epub|pdf|vol\.?|volume|edi[çc][ãa]o)[^)]*\)\s*/gi, ' ')
    .replace(/\s*\[[^\]]*\]\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function getCoreTitleNative(text: string): string {
  const stripped = stripTitleNoiseNative(text);
  return stripped.split(/\s*[:—–]\s*/)[0]?.trim() || stripped;
}

function getSigTokensNative(text: string): string[] {
  return normalizeText(text)
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !TITLE_STOPWORDS_NATIVE.has(t));
}

function matchesExactTitleNative(candidateTitle: string, targetTitle: string): boolean {
  const normCandFull = normalizeText(stripTitleNoiseNative(candidateTitle)).replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  const normTargetFull = normalizeText(stripTitleNoiseNative(targetTitle)).replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!normCandFull || !normTargetFull) return false;
  if (normCandFull === normTargetFull) return true;

  const normCandCore = normalizeText(getCoreTitleNative(candidateTitle)).replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  const normTargetCore = normalizeText(getCoreTitleNative(targetTitle)).replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  if (normCandCore && normTargetCore && normCandCore === normTargetCore) return true;

  const candTokens = getSigTokensNative(getCoreTitleNative(candidateTitle));
  const targetTokens = getSigTokensNative(getCoreTitleNative(targetTitle));
  if (candTokens.length === 0 || targetTokens.length === 0) return false;

  const candSet = new Set(candTokens);
  const hits = targetTokens.filter((t) => candSet.has(t)).length;
  const requiredHits = targetTokens.length <= 3 ? targetTokens.length : Math.ceil(targetTokens.length * 0.85);
  if (hits < requiredHits) return false;

  const extraTokens = candTokens.filter((t) => !targetTokens.includes(t));
  if (targetTokens.length === 1 && extraTokens.length > 0) return false;
  if (extraTokens.length > 1) return false;
  return true;
}

function getAuthorTokensNative(author: string): string[] {
  return normalizeText(author)
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !['de', 'do', 'da', 'dos', 'das', 'jr', 'sr', 'filho', 'neto', 'von', 'van'].includes(t));
}

function authorMatchesTextNative(text: string, author: string): boolean {
  const clean = cleanAuthorNative(author);
  if (!clean) return true;
  const tokens = getAuthorTokensNative(clean);
  if (tokens.length === 0) return true;
  const normText = ` ${normalizeText(text).replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim()} `;
  if (tokens.length === 1) return normText.includes(` ${tokens[0]} `);
  const surname = tokens[tokens.length - 1];
  const first = tokens[0];
  if (!normText.includes(` ${surname} `)) return false;
  if (surname.length <= 5) return normText.includes(` ${first} `);
  return true;
}

function authorMatchesListNative(candidateAuthors: string[], targetAuthor: string): boolean {
  const clean = cleanAuthorNative(targetAuthor);
  if (!clean) return true;
  if (!Array.isArray(candidateAuthors) || candidateAuthors.length === 0) return false;
  const targetTokens = getAuthorTokensNative(clean);
  if (targetTokens.length === 0) return true;
  const surname = targetTokens[targetTokens.length - 1];
  const first = targetTokens[0];
  return candidateAuthors.some((cand) => {
    const candTokens = getAuthorTokensNative(cand);
    if (!candTokens.includes(surname)) return false;
    if (targetTokens.length === 1) return true;
    return candTokens.includes(first) || candTokens.some((ct) => ct.startsWith(first[0]) && surname.length >= 5 && ct.length === 1);
  });
}

function isLikelyBookSummary(text: string): boolean {
  return /(livro|romance|obra|novela|série|trilogia|saga|conto|biografia|publicad[oa]|escrit[oa]|autor|autora|protagonista|história|book|novel|series|written by|published|fantasy|memoir|story|follows)/i.test(
    text
  );
}

async function fetchWikiDirect(lang: 'pt' | 'en', query: string, author: string): Promise<{ title: string; extract: string } | null> {
  const cleanAuth = cleanAuthorNative(author);
  const searchTerm = cleanAuth
    ? lang === 'pt'
      ? `"${query}" "${cleanAuth}" livro`
      : `"${query}" "${cleanAuth}" novel book`
    : lang === 'pt'
      ? `${query} livro`
      : `${query} book novel`;
  const searchUrl = `https://${lang}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
    searchTerm
  )}&format=json&srlimit=5&origin=*`;

  const searchData = await fetchJsonWithTimeout(searchUrl, 4500);
  const candidates: Array<{ title?: string }> = Array.isArray(searchData?.query?.search)
    ? searchData.query.search
    : [];

  for (const cand of candidates) {
    const title = cand?.title ? String(cand.title) : '';
    if (!title || !matchesExactTitleNative(title, query)) continue;
    const summaryUrl = `https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title)}`;
    const sum = await fetchJsonWithTimeout(summaryUrl, 4500);
    if (!sum || sum.type === 'disambiguation' || typeof sum.extract !== 'string') continue;
    const extract = sum.extract.trim();
    if (extract.length < 60) continue;
    if (!isLikelyBookSummary(extract) && !isLikelyBookSummary(String(sum.description || ''))) continue;
    if (cleanAuth && !authorMatchesTextNative(`${extract} ${String(sum.description || '')}`, cleanAuth)) continue;
    return { title: String(sum.title || title), extract };
  }
  return null;
}

async function fetchOpenLibSummaryDirect(query: string, author: string): Promise<{ title: string; author?: string; extract: string } | null> {
  const cleanAuth = cleanAuthorNative(author);
  const params = new URLSearchParams({
    title: query,
    limit: '6',
    fields: 'key,title,author_name,first_publish_year',
  });
  if (cleanAuth) params.set('author', cleanAuth);
  const searchData = await fetchJsonWithTimeout(
    `https://openlibrary.org/search.json?${params.toString()}`,
    4500
  );
  const docs: any[] = Array.isArray(searchData?.docs) ? searchData.docs : [];
  for (const doc of docs) {
    if (!doc?.key || !doc?.title || !matchesExactTitleNative(String(doc.title), query)) continue;
    const docAuthors: string[] = Array.isArray(doc.author_name)
      ? doc.author_name.map((a: unknown) => String(a))
      : [];
    if (cleanAuth && !authorMatchesListNative(docAuthors, cleanAuth)) continue;
    const workData = await fetchJsonWithTimeout(`https://openlibrary.org${doc.key}.json`, 4500);
    const rawDesc =
      typeof workData?.description === 'string'
        ? workData.description
        : typeof workData?.description?.value === 'string'
          ? workData.description.value
          : '';
    if (rawDesc && rawDesc.trim().length >= 50) {
      return {
        title: String(doc.title).trim(),
        author: docAuthors[0] || undefined,
        extract: rawDesc.trim(),
      };
    }
  }
  return null;
}

export async function fetchBookSummaryDirect(rawQuery: string, rawAuthor?: string): Promise<DirectBookSummary> {
  const q = rawQuery.trim();
  const a = cleanAuthorNative(rawAuthor);
  if (q.length < 2) return { summary: null };
  try {
    const [wikiPt, openLib] = await Promise.all([
      fetchWikiDirect('pt', q, a),
      fetchOpenLibSummaryDirect(q, a),
    ]);
    if (wikiPt) {
      return {
        summary: cleanSynopsisText(wikiPt.extract, 420),
        title: wikiPt.title,
        subtitle: a || undefined,
        source: 'Google & Wikipedia',
      };
    }
    if (openLib) {
      let text = cleanSynopsisText(openLib.extract, 460);
      try {
        const isPt = /\b(é um|é uma|foi|livro|história|romance|autor|publicado|mundo|vida|após|sobre|quando)\b/i.test(text);
        if (!isPt) text = await translateTextDirect(text, 'pt');
      } catch {
        // Keep original text if translation fails
      }
      return {
        summary: cleanSynopsisText(text, 420),
        title: openLib.title,
        subtitle: openLib.author || a || undefined,
        source: 'Open Library',
      };
    }
    const wikiEn = await fetchWikiDirect('en', q, a);
    if (wikiEn) {
      let text = cleanSynopsisText(wikiEn.extract, 460);
      try {
        text = await translateTextDirect(text, 'pt');
      } catch {
        // Keep original text
      }
      return {
        summary: cleanSynopsisText(text, 420),
        title: wikiEn.title,
        subtitle: a || undefined,
        source: 'Google & Wikipedia',
      };
    }
    return { summary: null };
  } catch {
    return { summary: null };
  }
}

export async function sendFeedbackDirect(firstName: string, message: string): Promise<{ ok: boolean }> {
  const firstToken = (firstName || '').trim().split(/\s+/)[0] || '';
  const cleanFirstName = firstToken.replace(/[^\p{L}\p{N}'-]/gu, '').slice(0, 40) || 'Leitor';
  const cleanMessage = (message || '').trim().slice(0, 2000);
  if (cleanMessage.length < 3) {
    throw new Error('Escreva uma mensagem um pouco maior antes de enviar.');
  }

  const res = await fetch('https://formsubmit.co/ajax/melainevictor10@gmail.com', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      _subject: 'Novo feedback - YuBooks',
      _template: 'box',
      _captcha: 'false',
      Nome: cleanFirstName,
      Mensagem: cleanMessage,
    }),
  });
  if (!res.ok) {
    throw new Error('Não foi possível enviar o feedback agora.');
  }
  return { ok: true };
}
