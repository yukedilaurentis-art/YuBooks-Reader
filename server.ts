import "dotenv/config";
import express from "express";
import path from "path";
import dnsSync from "node:dns";
import dns from "node:dns/promises";
import net from "node:net";
import { createServer as createViteServer } from "vite";
import { GoogleGenAI } from "@google/genai";
import { MsEdgeTTS, OUTPUT_FORMAT } from "msedge-tts";
import {
  DISCOVER_GENRES,
  DISCOVER_SOURCES,
  definePortugueseWord,
  fetchGenreFeed,
  fetchPersonalizedRecommendations,
  resolveDiscoverDetail,
  searchAllSources,
  searchSingleSource,
  sortWithPriority,
  type DiscoverSourceName,
} from "./server/discoverBooks";
import { createTelegramRouter } from "./server-telegram";
import { mapWithConcurrency } from "./src/utils/mapWithConcurrency";
import crypto from "node:crypto";

dnsSync.setDefaultResultOrder("ipv4first");

const app = express();
const PORT = 3000;

app.use(express.json({ limit: "2mb" }));

// Enable CORS for web, PWA, and Capacitor native apps (capacitor://, http://localhost)
app.use((_req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
  res.header("Access-Control-Allow-Headers", "Content-Type, Authorization, Accept, Origin, X-Requested-With");
  res.header("Access-Control-Expose-Headers", "Content-Disposition, Content-Type, Content-Length");
  if (_req.method === "OPTIONS") {
    return res.sendStatus(200);
  }
  next();
});

// Fixed Microsoft Edge TTS neural voices (no gender tags, no substitution)
const CURATED_NEURAL_VOICES = [
  { id: "pt-BR-AntonioNeural", name: "Antônio", lang: "pt-BR" },
  { id: "pt-BR-FranciscaNeural", name: "Francisca", lang: "pt-BR" },
  { id: "pt-BR-ThalitaMultilingualNeural", name: "Thalita", lang: "pt-BR" },
];
const ALLOWED_EDGE_VOICE_IDS = new Set(CURATED_NEURAL_VOICES.map((v) => v.id));

// Fast in-memory cache for legal/open book search results (10 min TTL)
interface ServerBookResult {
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

const ALLOWED_EBOOK_HOST_SUFFIXES = [
  "gutenberg.org",
  "gutendex.com",
  "archive.org",
  "openlibrary.org",
  "oceanofpdf.com",
  "standardebooks.org",
  "wikisource.org",
  "wikimedia.org",
  "wmcloud.org",
  "wiktionary.org",
  "dominiopublico.gov.br",
  "bbm.usp.br",
  "digital.bbm.usp.br",
  "bn.gov.br",
  "objdigital.bn.br",
  "scielo.org",
  "books.scielo.org",
  "camara.leg.br",
  "bd.camara.leg.br",
  "senado.leg.br",
  "www2.senado.leg.br",
  "t.me",
  "telesco.pe",
  "telegram-cdn.org",
];

function isAllowedEbookHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return ALLOWED_EBOOK_HOST_SUFFIXES.some(
    (suffix) => host === suffix || host.endsWith(`.${suffix}`)
  );
}

function isPrivateOrReservedIp(ip: string): boolean {
  let normalized = ip.toLowerCase();
  if (normalized.startsWith("::ffff:")) {
    normalized = normalized.slice(7);
  }
  const ipVersion = net.isIP(normalized);
  if (ipVersion === 4) {
    const parts = normalized.split(".").map((n) => parseInt(n, 10));
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (ipVersion === 6) {
    if (normalized === "::" || normalized === "::1") return true;
    if (normalized.startsWith("fe80:") || normalized.startsWith("fc") || normalized.startsWith("fd")) {
      return true;
    }
    if (normalized.startsWith("ff")) return true;
    return false;
  }
  return true;
}

async function assertSafeEbookUrl(rawUrl: string): Promise<URL> {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("Protocolo de URL não permitido.");
  }
  if (parsed.username || parsed.password) {
    throw new Error("Credenciais na URL não são permitidas.");
  }
  if (!isAllowedEbookHostname(parsed.hostname)) {
    throw new Error("Domínio não autorizado para download direto.");
  }
  if (net.isIP(parsed.hostname)) {
    if (isPrivateOrReservedIp(parsed.hostname)) {
      throw new Error("Endereço IP não permitido.");
    }
  } else {
    const records = await dns.lookup(parsed.hostname, { all: true });
    if (!records || records.length === 0 || records.some((r) => isPrivateOrReservedIp(r.address))) {
      throw new Error("Endereço de destino inválido.");
    }
  }
  return parsed;
}

async function fetchSafeWithRedirects(
  rawUrl: string,
  timeoutMs: number,
  headers: Record<string, string> = {}
): Promise<{ response: Response; finalUrl: string }> {
  let currentUrl = rawUrl;
  for (let hop = 0; hop < 6; hop++) {
    const safeUrl = await assertSafeEbookUrl(currentUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(safeUrl.toString(), {
        signal: controller.signal,
        redirect: "manual",
        headers: {
          "User-Agent": "YuBooksReader/1.0",
          ...headers,
        },
      });
      clearTimeout(timer);

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location");
        if (!location) {
          throw new Error("Redirecionamento inválido.");
        }
        currentUrl = new URL(location, safeUrl).toString();
        continue;
      }

      return { response, finalUrl: safeUrl.toString() };
    } catch (err) {
      clearTimeout(timer);
      throw err;
    }
  }
  throw new Error("Excesso de redirecionamentos ao baixar o livro.");
}

function inferExtFromUrl(urlStr: string): string | undefined {
  const lower = urlStr.toLowerCase().split("?")[0].split("#")[0];
  if (lower.endsWith(".epub") || lower.includes(".epub.") || lower.includes("epub3")) return "epub";
  if (lower.endsWith(".pdf")) return "pdf";
  if (lower.endsWith(".txt")) return "txt";
  if (lower.endsWith(".docx")) return "docx";
  if (lower.endsWith(".mobi")) return "mobi";
  if (lower.endsWith(".azw3")) return "azw3";
  return undefined;
}

function sanitizeDownloadFilename(rawName: string, fallbackExt = "epub"): string {
  const base = rawName
    .replace(/[/\\?%*:|"<>]/g, "_")
    .replace(/[^\w.\- ()\u00C0-\u024F]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
  if (!base) return `livro.${fallbackExt}`;
  if (/\.(epub|pdf|txt|docx|mobi|azw3)$/i.test(base)) return base;
  return `${base}.${fallbackExt}`;
}

const bookSearchCache = new Map<string, { expiresAt: number; results: ServerBookResult[] }>();
const BOOK_SEARCH_CACHE_TTL_MS = 10 * 60 * 1000;

async function fetchJsonWithTimeout(url: string, timeoutMs: number): Promise<any | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { "User-Agent": "YuBooksReader/1.0" },
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCharCode(Number(dec)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function stripHtmlTags(input: string): string {
  return decodeHtmlEntities(input.replace(/<[^>]+>/g, " "));
}

async function searchOceanOfPdf(rawQuery: string, timeoutMs: number): Promise<ServerBookResult[]> {
  const encoded = encodeURIComponent(rawQuery);
  const searchUrl = `https://oceanofpdf.com/?s=${encoded}`;
  const parsed: ServerBookResult[] = [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(searchUrl, {
      signal: controller.signal,
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9,pt-BR;q=0.8",
      },
    });
    if (res.ok) {
      const html = await res.text();
      const articleRegex = /<article\b[^>]*>([\s\S]*?)<\/article>/gi;
      let match: RegExpExecArray | null;
      let idx = 0;
      while ((match = articleRegex.exec(html)) !== null && idx < 12) {
        const block = match[1];
        const linkMatch =
          /<h[1-4][^>]*class="[^"]*entry-title[^"]*"[^>]*>[\s\S]*?<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(
            block
          ) || /<a[^>]*rel="bookmark"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(block);
        if (!linkMatch) continue;

        const postUrl = linkMatch[1].trim();
        const rawTitle = stripHtmlTags(linkMatch[2]);
        if (!postUrl || !rawTitle) continue;

        const cleanTitle = rawTitle
          .replace(/^\[(?:PDF|EPUB|MOBI|AZW3|PDF\/EPUB)\]\s*/i, "")
          .replace(/\s+Download$/i, "")
          .trim();

        let author = "Ocean of PDF";
        const byMatch = /\bby\s+([A-Z][^–—|\n<]{2,50})$/i.exec(cleanTitle);
        if (byMatch?.[1]) {
          author = byMatch[1].trim();
        } else {
          const authorMeta = /Author[:\s]*<[^>]*>([^<]+)</i.exec(block);
          if (authorMeta?.[1]) author = stripHtmlTags(authorMeta[1]);
        }

        const imgMatch = /<img[^>]+(?:data-src|src)="([^"]+)"/i.exec(block);
        const coverUrl =
          imgMatch?.[1] && /^https?:\/\//i.test(imgMatch[1]) ? imgMatch[1].trim() : undefined;

        const formats: string[] = [];
        if (/\bpdf\b/i.test(block)) formats.push("PDF");
        if (/\bepub\b/i.test(block)) formats.push("EPUB");

        const slugId =
          postUrl
            .replace(/^https?:\/\/(?:www\.)?oceanofpdf\.com\/?/i, "")
            .replace(/[^a-z0-9]+/gi, "-")
            .slice(0, 48) || String(idx);

        parsed.push({
          id: `oop-${slugId}-${idx}`,
          title: cleanTitle,
          author,
          format: formats.length > 0 ? formats.join(", ") : "PDF, EPUB",
          source: "Ocean of PDF",
          url: postUrl,
          coverUrl,
          directAccess: true,
        });
        idx += 1;
      }
    }
  } catch {
    // Fall back to direct OceanofPDF search result when edge/Cloudflare blocks server fetch
  } finally {
    clearTimeout(timer);
  }

  if (parsed.length === 0) {
    const slug = normalizeText(rawQuery).replace(/[^a-z0-9]+/g, "-").slice(0, 40) || "query";
    parsed.push({
      id: `oop-direct-${slug}`,
      title: rawQuery,
      author: "Busca direta em oceanofpdf.com",
      format: "PDF, EPUB",
      source: "Ocean of PDF",
      url: searchUrl,
      directAccess: true,
    });
  }

  return parsed;
}

async function searchGutenbergCatalog(rawQuery: string, timeoutMs: number): Promise<ServerBookResult[]> {
  const encoded = encodeURIComponent(rawQuery);
  const searchUrl = `https://www.gutenberg.org/ebooks/search/?query=${encoded}`;
  const results: ServerBookResult[] = [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(searchUrl, {
      signal: controller.signal,
      headers: {
        "User-Agent": "YuBooksReader/1.0",
        Accept: "text/html,application/xhtml+xml",
      },
    });
    if (!res.ok) return results;
    const html = await res.text();
    const itemRegex = /<li class="booklink">([\s\S]*?)<\/li>/gi;
    let match: RegExpExecArray | null;
    while ((match = itemRegex.exec(html)) !== null && results.length < 15) {
      const block = match[1];
      const hrefMatch = /href="\/ebooks\/(\d+)"/i.exec(block);
      const titleMatch = /<span class="title">([\s\S]*?)<\/span>/i.exec(block);
      if (!hrefMatch?.[1] || !titleMatch?.[1]) continue;

      const bookId = hrefMatch[1];
      const title = stripHtmlTags(titleMatch[1]);
      if (!title) continue;

      const authorMatch = /<span class="subtitle">([\s\S]*?)<\/span>/i.exec(block);
      const author = authorMatch?.[1] ? stripHtmlTags(authorMatch[1]) : "Domínio Público";

      const imgMatch = /<img[^>]+src="([^"]+)"/i.exec(block);
      let coverUrl: string | undefined;
      if (imgMatch?.[1]) {
        const rawSrc = imgMatch[1].trim();
        coverUrl = rawSrc.startsWith("http")
          ? rawSrc
          : `https://www.gutenberg.org${rawSrc.startsWith("/") ? "" : "/"}${rawSrc}`;
      }

      results.push({
        id: `pg-${bookId}`,
        title,
        author,
        format: "EPUB, TXT",
        source: "Project Gutenberg",
        url: `https://www.gutenberg.org/ebooks/${bookId}`,
        downloadUrl: `https://www.gutenberg.org/ebooks/${bookId}.epub.images`,
        downloadExt: "epub",
        coverUrl,
        directAccess: true,
      });
    }
  } catch {
    // Ignore transient Gutenberg errors
  } finally {
    clearTimeout(timer);
  }
  return results;
}

async function searchNossaBiblioteca(rawQuery: string, timeoutMs: number): Promise<ServerBookResult[]> {
  const channelUrl = "https://t.me/NOSSABIBLIOTECABR5";
  const previewUrl = `https://t.me/s/NOSSABIBLIOTECABR5?q=${encodeURIComponent(rawQuery)}`;
  const results: ServerBookResult[] = [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(previewUrl, {
      signal: controller.signal,
      headers: { "User-Agent": "Mozilla/5.0" },
    });
    if (res.ok) {
      const html = await res.text();
      const msgRegex = /<div class="tgme_widget_message_wrap[\s\S]*?<\/div>\s*<\/div>\s*<\/div>/gi;
      let match: RegExpExecArray | null;
      let idx = 0;
      while ((match = msgRegex.exec(html)) !== null && idx < 10) {
        const block = match[0];
        const postMatch = /data-post="([^"]+)"/i.exec(block);
        const textMatch = /<div class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(block);
        const docMatch = /<div class="tgme_widget_message_document_title[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(block);
        const titleText = stripHtmlTags(docMatch?.[1] || textMatch?.[1] || "").slice(0, 120);
        if (!titleText) continue;
        const postUrl = postMatch?.[1] ? `https://t.me/${postMatch[1]}` : channelUrl;
        results.push({
          id: `tg-nb-${idx}-${normalizeText(titleText).slice(0, 24)}`,
          title: titleText,
          author: "Nossa Biblioteca BR",
          format: /\.pdf\b/i.test(titleText) ? "PDF" : /\.epub\b/i.test(titleText) ? "EPUB" : "EPUB, PDF",
          source: "Nossa Biblioteca BR",
          url: postUrl,
          language: "PT",
          directAccess: false,
        });
        idx += 1;
      }
    }
  } catch {
    // Fallback to direct Telegram group link below
  } finally {
    clearTimeout(timer);
  }

  if (results.length === 0) {
    const slug = normalizeText(rawQuery).replace(/[^a-z0-9]+/g, "-").slice(0, 40) || "query";
    results.push({
      id: `tg-nb-direct-${slug}`,
      title: rawQuery,
      author: "Grupo Telegram • NOSSA BIBLIOTECA BR",
      format: "EPUB, PDF",
      source: "Nossa Biblioteca BR",
      url: channelUrl,
      language: "PT",
      directAccess: false,
    });
  }

  return results;
}

function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();
}

function scoreBookResult(item: ServerBookResult, normQuery: string): number {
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

  if (item.source === "Ocean of PDF") score += 45;
  if (item.language && item.language.toLowerCase().startsWith("pt")) score += 30;
  if (item.directAccess) score += 25;
  if (item.coverUrl) score += 15;
  if (item.year) score += 5;
  return score;
}

// In-memory LRU cache & in-flight dedup for synthesized MP3 chunks
const ttsCache = new Map<string, Buffer>();
const ttsInFlight = new Map<string, Promise<Buffer>>();
const MAX_TTS_CACHE_ITEMS = 600;

function setTtsCache(key: string, buf: Buffer) {
  if (ttsCache.has(key)) {
    ttsCache.delete(key);
  } else if (ttsCache.size >= MAX_TTS_CACHE_ITEMS) {
    const oldestKey = ttsCache.keys().next().value;
    if (oldestKey) ttsCache.delete(oldestKey);
  }
  ttsCache.set(key, buf);
}

function sanitizeSpeakableText(text: string): string {
  return text
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\u200B-\u200F\uFEFF]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function escapeXmlForSsml(text: string): string {
  return sanitizeSpeakableText(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function buildEdgeSsml(
  text: string,
  voice: string,
  ratePct: number,
  pitchPct: number
): string {
  const safeText = escapeXmlForSsml(text);
  const voiceLocale = /^([a-z]{2,3}-[A-Z]{2})/.exec(voice)?.[1] || "pt-BR";
  const attrs: string[] = [];
  if (ratePct !== 0) {
    attrs.push(`rate="${ratePct >= 0 ? "+" : ""}${ratePct}%"`);
  }
  // pt-BR-AntonioNeural closes the Edge TTS stream when a pitch attribute is sent in SSML
  if (pitchPct !== 0 && voice !== "pt-BR-AntonioNeural") {
    attrs.push(`pitch="${pitchPct >= 0 ? "+" : ""}${pitchPct}%"`);
  }
  const inner =
    attrs.length > 0
      ? `<prosody ${attrs.join(" ")}>${safeText}</prosody>`
      : safeText;
  return `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${voiceLocale}"><voice name="${voice}">${inner}</voice></speak>`;
}

// Priority semaphore so live user playback never waits behind background prefetching
const MAX_CONCURRENT_EDGE_SOCKETS = 24;
type EdgePriority = "live" | "prefetch";
let activeEdgeSockets = 0;
const edgeLiveWaiters: Array<() => void> = [];
const edgePrefetchWaiters: Array<() => void> = [];

async function withEdgeSocketSlot<T>(
  priority: EdgePriority,
  fn: () => Promise<T>
): Promise<T> {
  if (activeEdgeSockets >= MAX_CONCURRENT_EDGE_SOCKETS) {
    await new Promise<void>((resolve) => {
      if (priority === "live") edgeLiveWaiters.push(resolve);
      else edgePrefetchWaiters.push(resolve);
    });
  }
  activeEdgeSockets += 1;
  try {
    return await fn();
  } finally {
    activeEdgeSockets = Math.max(0, activeEdgeSockets - 1);
    const next = edgeLiveWaiters.shift() || edgePrefetchWaiters.shift();
    if (next) next();
  }
}

async function synthesizeWithEdgeTts(
  text: string,
  voice: string,
  ratePct: number,
  pitchPct: number,
  timeoutMs = 8000,
  signal?: AbortSignal
): Promise<Buffer> {
  if (signal?.aborted) {
    throw new Error("Cancelled");
  }

  const safeText = sanitizeSpeakableText(text);
  const tts = new MsEdgeTTS({ connectionTimeoutMs: 4500, synthesisTimeoutMs: timeoutMs });
  let aborted = false;
  let activeStream: (NodeJS.ReadableStream & { destroy?: () => void }) | null = null;

  const safeClose = () => {
    try {
      activeStream?.destroy?.();
    } catch {
      // Ignore stream destroy error
    }
    try {
      tts.close();
    } catch {
      // Ignore socket cleanup errors
    }
  };

  const onAbort = () => {
    aborted = true;
    safeClose();
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  try {
    await tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
    if (aborted) throw new Error("Cancelled");

    // Always use XML-escaped SSML via rawToStream (tts.toStream fails to XML-escape `&`, `<`, `>`
    // and injects `<prosody>` even for default rate/pitch, causing higher pt-BR-AntonioNeural drops).
    const { audioStream } = tts.rawToStream(
      buildEdgeSsml(safeText, voice, ratePct, pitchPct)
    );
    activeStream = audioStream;

    return await new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = [];
      let settled = false;
      const finish = (err?: Error, buf?: Buffer) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        if (err) reject(err);
        else resolve(buf!);
      };

      const timeout = setTimeout(() => {
        safeClose();
        finish(new Error("Tempo limite excedido ao conectar com o serviço de voz."));
      }, timeoutMs);

      if (aborted) {
        finish(new Error("Cancelled"));
        return;
      }

      audioStream.on("data", (chunk: Buffer) => {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      });
      audioStream.on("end", () => {
        const result = Buffer.concat(chunks);
        if (result.length < 256) {
          finish(new Error("O serviço de voz retornou áudio vazio."));
        } else {
          finish(undefined, result);
        }
      });
      audioStream.on("error", (err: Error) => {
        finish(err);
      });
      audioStream.once("close", () => {
        setImmediate(() => {
          if (!settled) {
            finish(new Error("Conexão de áudio encerrada antes de concluir a síntese."));
          }
        });
      });
    });
  } finally {
    signal?.removeEventListener("abort", onAbort);
    safeClose();
  }
}

async function synthesizeWithEdgeTtsRetry(
  text: string,
  voice: string,
  ratePct: number,
  pitchPct: number,
  priority: EdgePriority = "live"
): Promise<Buffer> {
  // Microsoft's pt-BR-AntonioNeural intermittently closes individual connections mid-stream
  // after ~2.4s (no turn.end), while healthy turns complete in ~1.5-6.5s.
  // Staggered parallel capacity with immediate replacement on early failure keeps live playback
  // fast without starving the Edge socket pool during background prefetching.
  const isAntonio = voice === "pt-BR-AntonioNeural";
  const maxAttempts = isAntonio ? (priority === "live" ? 14 : 10) : 5;
  const maxParallel = isAntonio ? (priority === "live" ? 4 : 2) : (priority === "live" ? 2 : 1);
  const overallDeadlineMs = isAntonio ? (priority === "live" ? 15000 : 16000) : 12000;
  const rampDelaysMs = isAntonio
    ? priority === "live"
      ? [0, 200, 450, 750]
      : [0, 400]
    : [0, 900];
  const deadline = Date.now() + overallDeadlineMs;

  return await new Promise<Buffer>((resolve, reject) => {
    let settled = false;
    let started = 0;
    let inFlight = 0;
    let allowedParallel = 1;
    let lastError: unknown = null;
    const controllers: AbortController[] = [];
    const timers: Array<ReturnType<typeof setTimeout>> = [];

    const cancelAll = () => {
      for (const timer of timers) clearTimeout(timer);
      timers.length = 0;
      for (const c of controllers) {
        try {
          c.abort();
        } catch {
          // Ignore abort error
        }
      }
    };

    const pump = () => {
      if (settled) return;
      if ((started >= maxAttempts || Date.now() >= deadline) && inFlight === 0) {
        settled = true;
        cancelAll();
        reject(
          lastError instanceof Error
            ? lastError
            : new Error("Falha ao sintetizar áudio com Microsoft Edge TTS.")
        );
        return;
      }

      while (
        !settled &&
        started < maxAttempts &&
        inFlight < allowedParallel &&
        Date.now() < deadline
      ) {
        started += 1;
        inFlight += 1;
        const controller = new AbortController();
        controllers.push(controller);
        const remainingMs = Math.max(3000, Math.min(8000, deadline - Date.now()));

        withEdgeSocketSlot(priority, () =>
          synthesizeWithEdgeTts(text, voice, ratePct, pitchPct, remainingMs, controller.signal)
        ).then(
          (buf) => {
            inFlight -= 1;
            if (settled) return;
            settled = true;
            cancelAll();
            resolve(buf);
          },
          (err) => {
            inFlight -= 1;
            if (settled) return;
            if (err?.message !== "Cancelled") {
              lastError = err;
            }
            pump();
          }
        );
      }
    };

    rampDelaysMs.forEach((delay, idx) => {
      const targetParallel = Math.min(maxParallel, idx + 1);
      if (delay === 0) {
        allowedParallel = Math.max(allowedParallel, targetParallel);
        pump();
      } else {
        timers.push(
          setTimeout(() => {
            if (settled) return;
            allowedParallel = Math.max(allowedParallel, targetParallel);
            pump();
          }, delay)
        );
      }
    });

    timers.push(
      setTimeout(() => {
        if (!settled) {
          settled = true;
          cancelAll();
          reject(
            lastError instanceof Error
              ? lastError
              : new Error("Tempo esgotado ao gerar áudio com o serviço de voz.")
          );
        }
      }, overallDeadlineMs + 300)
    );
  });
}

// Initialize Gemini SDK with telemetry header
const apiKey = process.env.GEMINI_API_KEY;
let ai: GoogleGenAI | null = null;

if (apiKey) {
  ai = new GoogleGenAI({
    apiKey: apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      }
    }
  });
} else {
  console.warn("GEMINI_API_KEY environment variable is not defined. AI assistant features will be unavailable.");
}

// In-memory session store for native Capacitor Google Auth token exchange (5 min TTL)
const authSessionMap = new Map<string, { idToken: string; name?: string; email?: string; expiresAt: number }>();

const NATIVE_AUTH_SESSION_RE = /^[a-f0-9]{64}$/;

app.post("/api/auth/complete", (req, res) => {
  const session = typeof req.body?.session === "string" ? req.body.session.trim() : "";
  const idToken = typeof req.body?.idToken === "string" ? req.body.idToken.trim() : "";
  if (!NATIVE_AUTH_SESSION_RE.test(session) || !idToken || idToken.length > 8192) {
    return res.status(400).json({ error: "Parâmetros inválidos para autenticação." });
  }
  const existing = authSessionMap.get(session);
  if (existing && existing.expiresAt > Date.now()) {
    return res.status(409).json({ error: "Sessão de autenticação já concluída." });
  }
  authSessionMap.set(session, {
    idToken,
    name: typeof req.body?.name === "string" ? req.body.name : undefined,
    email: typeof req.body?.email === "string" ? req.body.email : undefined,
    expiresAt: Date.now() + 5 * 60 * 1000,
  });
  return res.json({ ok: true });
});

app.get("/api/auth/poll", (req, res) => {
  const session = typeof req.query?.session === "string" ? req.query.session.trim() : "";
  if (!NATIVE_AUTH_SESSION_RE.test(session)) {
    return res.status(400).json({ error: "Sessão não informada." });
  }
  const entry = authSessionMap.get(session);
  if (entry && entry.expiresAt > Date.now()) {
    authSessionMap.delete(session);
    return res.json({ ready: true, idToken: entry.idToken, name: entry.name, email: entry.email });
  }
  return res.json({ ready: false });
});

// API routes first
app.get("/api/tts/voices", (_req, res) => {
  res.json({ voices: CURATED_NEURAL_VOICES });
});

// Per-user encrypted Telegram MTProto routes (Firebase ID token required)
app.use("/api/telegram", createTelegramRouter());

// ---- Discover (Explorar) Multi-Source Public Book Routes ----
const coverCache = new Map<string, { expiresAt: number; buffer: Buffer; contentType: string }>();

app.get("/api/discover/sources", (_req, res) => {
  res.json({
    sources: DISCOVER_SOURCES,
    genres: DISCOVER_GENRES.map((g) => ({ slug: g.slug, label: g.label })),
  });
});

app.get("/api/discover/genre/:slug", async (req, res) => {
  const slug = String(req.params.slug || "").trim().slice(0, 48);
  const offset = Math.max(0, Math.min(200, Number.parseInt(String(req.query.offset || "0"), 10) || 0));
  const limit = Math.max(4, Math.min(24, Number.parseInt(String(req.query.limit || "12"), 10) || 12));
  const rawMode = String(req.query.mode || "recomendados");
  const mode: "recomendados" | "mais_lidos" | "novidades" =
    rawMode === "mais_lidos" || rawMode === "novidades" ? rawMode : "recomendados";

  try {
    const data = await fetchGenreFeed(slug, offset, limit, mode);
    return res.json(data);
  } catch {
    return res.json({ books: [], hasMore: false, label: slug });
  }
});

app.post("/api/discover/recommended", async (req, res) => {
  const rawLibrary = Array.isArray(req.body?.library) ? req.body.library : [];
  const library = rawLibrary.slice(0, 30).map((b: any) => ({
    title: typeof b?.title === "string" ? b.title.slice(0, 140) : "",
    author: typeof b?.author === "string" ? b.author.slice(0, 100) : "",
    collection: typeof b?.collection === "string" ? b.collection.slice(0, 60) : "",
    synopsis: typeof b?.synopsis === "string" ? b.synopsis.slice(0, 200) : "",
  }));
  const offset = Math.max(0, Math.min(120, Number(req.body?.offset) || 0));
  const limit = Math.max(4, Math.min(24, Number(req.body?.limit) || 14));

  try {
    const data = await fetchPersonalizedRecommendations(library, offset, limit);
    return res.json(data);
  } catch {
    return res.json({ books: [], hasMore: false, personalized: false });
  }
});

app.get("/api/discover/search-source", async (req, res) => {
  const rawQuery = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 120) : "";
  const rawSource = typeof req.query.source === "string" ? req.query.source.trim() : "";
  if (rawQuery.length < 2) {
    return res.json({ source: rawSource, results: [] });
  }
  const matched = DISCOVER_SOURCES.find((s) => s.toLowerCase() === rawSource.toLowerCase()) as
    | DiscoverSourceName
    | undefined;
  if (!matched) {
    return res.status(400).json({ error: "Fonte inválida.", results: [] });
  }
  try {
    const results = sortWithPriority(await searchSingleSource(matched, rawQuery), rawQuery);
    return res.json({ source: matched, results });
  } catch {
    return res.json({ source: matched, results: [] });
  }
});

app.get("/api/discover/search", async (req, res) => {
  const rawQuery = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 120) : "";
  const sourceFilter = typeof req.query.source === "string" ? req.query.source.trim() : "Todos";
  if (rawQuery.length < 2) {
    return res.json({ results: [] });
  }
  try {
    const results = await searchAllSources(rawQuery, sourceFilter);
    return res.json({ results });
  } catch {
    return res.json({ results: [] });
  }
});

app.get("/api/discover/detail", async (req, res) => {
  const source = typeof req.query.source === "string" ? req.query.source.trim().slice(0, 60) : "";
  const resolveUrl = typeof req.query.resolveUrl === "string" ? req.query.resolveUrl.trim().slice(0, 500) : "";
  if (!resolveUrl) {
    return res.json({});
  }
  try {
    await assertSafeEbookUrl(resolveUrl);
    const detail = await resolveDiscoverDetail(source, resolveUrl);
    return res.json(detail);
  } catch {
    return res.json({});
  }
});

app.get("/api/discover/download", async (req, res) => {
  const rawUrl = typeof req.query.url === "string" ? req.query.url.trim() : "";
  const resolveUrl = typeof req.query.resolveUrl === "string" ? req.query.resolveUrl.trim() : "";
  const source = typeof req.query.source === "string" ? req.query.source.trim() : "";
  const prefer = req.query.prefer === "pdf" ? "pdf" : "epub";
  const requestedFilename = typeof req.query.filename === "string" ? req.query.filename.trim() : "livro";

  try {
    let targetUrl = rawUrl;
    if (!targetUrl && resolveUrl) {
      await assertSafeEbookUrl(resolveUrl);
      const resolved = await resolveDiscoverDetail(source, resolveUrl);
      targetUrl =
        prefer === "epub"
          ? resolved.epubUrl || resolved.pdfUrl || resolved.downloadUrl || ""
          : resolved.pdfUrl || resolved.epubUrl || resolved.downloadUrl || "";
    }

    if (!targetUrl) {
      return res.status(404).json({ error: "Arquivo indisponível." });
    }

    const { response, finalUrl } = await fetchSafeWithRedirects(targetUrl, 30000);
    if (!response.ok) {
      return res.status(502).json({ error: "Não foi possível baixar o livro agora." });
    }

    const contentType = (response.headers.get("content-type") || "application/octet-stream").toLowerCase();
    if (contentType.includes("text/html")) {
      return res.status(422).json({ error: "Arquivo direto indisponível nesta fonte." });
    }

    const maxBytes = 50 * 1024 * 1024;
    const contentLengthHeader = Number(response.headers.get("content-length") || "0");
    if (Number.isFinite(contentLengthHeader) && contentLengthHeader > maxBytes) {
      return res.status(413).json({ error: "Arquivo excede o limite de 50 MB." });
    }

    const buf = Buffer.from(await response.arrayBuffer());
    if (buf.length > maxBytes) {
      return res.status(413).json({ error: "Arquivo excede o limite de 50 MB." });
    }
    if (buf.length < 128) {
      return res.status(502).json({ error: "Arquivo incompleto." });
    }

    const ext =
      inferExtFromUrl(finalUrl) ||
      (contentType.includes("epub")
        ? "epub"
        : contentType.includes("pdf")
          ? "pdf"
          : contentType.includes("zip")
            ? "epub"
            : prefer);
    const outType =
      ext === "pdf"
        ? "application/pdf"
        : ext === "epub"
          ? "application/epub+zip"
          : contentType;
    const safeFilename = sanitizeDownloadFilename(requestedFilename, ext);

    res.setHeader("Content-Type", outType);
    res.setHeader("Content-Length", String(buf.length));
    res.setHeader("Content-Disposition", `attachment; filename="${safeFilename}"`);
    return res.send(buf);
  } catch {
    return res.status(502).json({ error: "Falha ao baixar o arquivo." });
  }
});

app.get("/api/discover/cover", async (req, res) => {
  const rawUrl = typeof req.query.url === "string" ? req.query.url.trim() : "";
  if (!rawUrl) return res.status(400).end();

  const cached = coverCache.get(rawUrl);
  if (cached && cached.expiresAt > Date.now()) {
    res.setHeader("Content-Type", cached.contentType);
    res.setHeader("Cache-Control", "public, max-age=86400");
    return res.send(cached.buffer);
  }

  try {
    const { response } = await fetchSafeWithRedirects(rawUrl, 5000, {
      Accept: "image/avif,image/webp,image/jpeg,image/png,*/*",
    });
    if (!response.ok) return res.status(404).end();
    const contentType = (response.headers.get("content-type") || "image/jpeg").toLowerCase();
    if (!contentType.startsWith("image/")) return res.status(404).end();
    const buf = Buffer.from(await response.arrayBuffer());
    if (buf.length < 200 || buf.length > 3 * 1024 * 1024) return res.status(404).end();

    if (coverCache.size >= 300) {
      const oldest = coverCache.keys().next().value;
      if (oldest) coverCache.delete(oldest);
    }
    coverCache.set(rawUrl, {
      expiresAt: Date.now() + 60 * 60 * 1000,
      buffer: buf,
      contentType,
    });

    res.setHeader("Content-Type", contentType);
    res.setHeader("Cache-Control", "public, max-age=86400");
    return res.send(buf);
  } catch {
    return res.status(404).end();
  }
});

// ---- Discrete Free Portuguese Dictionary (Wiktionary PT) ----
app.get("/api/dictionary/define", async (req, res) => {
  const rawWord = typeof req.query.word === "string" ? req.query.word.trim().slice(0, 48) : "";
  if (!rawWord || rawWord.length < 2) {
    return res.json({ found: false });
  }
  try {
    const result = await definePortugueseWord(rawWord);
    if (!result) {
      return res.json({ found: false, word: rawWord });
    }
    return res.json({ found: true, ...result });
  } catch {
    return res.json({ found: false, word: rawWord });
  }
});

app.get("/api/books/search", async (req, res) => {
  const rawQuery = typeof req.query.q === "string" ? req.query.q.trim() : "";
  if (rawQuery.length < 2) {
    return res.json({ results: [] });
  }

  const normQuery = normalizeText(rawQuery);
  const sourceFilter = typeof req.query.source === "string" ? req.query.source.trim() : "";
  const filterBySource = (items: ServerBookResult[]) =>
    sourceFilter && sourceFilter !== "Todos"
      ? items.filter((item) => item.source.toLowerCase() === sourceFilter.toLowerCase())
      : items;

  const cacheKey = normQuery;
  const cached = bookSearchCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return res.json({ results: filterBySource(cached.results) });
  }

  const encoded = encodeURIComponent(rawQuery);
  const iaQuery = encodeURIComponent(`(${rawQuery}) AND mediatype:texts`);

  const [openLibraryData, internetArchiveData, gutendexData, gutenbergDirectResults, oceanOfPdfResults, nossaBibliotecaResults] = await Promise.all([
    fetchJsonWithTimeout(
      `https://openlibrary.org/search.json?q=${encoded}&limit=18&fields=key,title,author_name,first_publish_year,cover_i,ia,language,ebook_access`,
      4500
    ),
    fetchJsonWithTimeout(
      `https://archive.org/advancedsearch.php?q=${iaQuery}&fl[]=identifier,title,creator,year,language,format&rows=18&page=1&output=json`,
      4500
    ),
    fetchJsonWithTimeout(
      `https://gutendex.com/books/?search=${encoded}`,
      3000
    ),
    searchGutenbergCatalog(rawQuery, 3500),
    searchOceanOfPdf(rawQuery, 2200),
    searchNossaBiblioteca(rawQuery, 1500),
  ]);

  const combined: ServerBookResult[] = [];
  const seenKeys = new Set<string>();

  const pushUnique = (item: ServerBookResult) => {
    const key = `${normalizeText(item.title)}|${normalizeText(item.author)}|${item.source}`;
    if (seenKeys.has(key) || !item.title.trim()) return;
    seenKeys.add(key);
    combined.push(item);
  };

  for (const item of oceanOfPdfResults) {
    pushUnique(item);
  }
  for (const item of nossaBibliotecaResults) {
    pushUnique(item);
  }

  if (Array.isArray(openLibraryData?.docs)) {
    for (let i = 0; i < openLibraryData.docs.length; i++) {
      const doc = openLibraryData.docs[i];
      if (!doc?.title) continue;
      const author =
        Array.isArray(doc.author_name) && doc.author_name.length > 0
          ? String(doc.author_name[0])
          : "Autor Desconhecido";
      const langs: string[] = Array.isArray(doc.language) ? doc.language : [];
      const lang = langs.includes("por")
        ? "PT"
        : langs[0]
          ? String(langs[0]).slice(0, 2).toUpperCase()
          : undefined;
      const hasArchiveId = Array.isArray(doc.ia) && doc.ia.length > 0;
      const isPublic = doc.ebook_access === "public" || doc.ebook_access === "borrowable";
      const url = isPublic && hasArchiveId
        ? `https://archive.org/details/${encodeURIComponent(String(doc.ia[0]))}`
        : doc.key
          ? `https://openlibrary.org${doc.key}`
          : `https://openlibrary.org/search?q=${encoded}`;
      const coverUrl =
        typeof doc.cover_i === "number"
          ? `https://covers.openlibrary.org/b/id/${doc.cover_i}-M.jpg`
          : undefined;
      const workId = doc.key ? String(doc.key).replace("/works/", "") : String(i);

      pushUnique({
        id: `ol-${workId}-${i}`,
        title: String(doc.title).trim(),
        author,
        format: isPublic ? "PDF, EPUB" : "Catálogo / Prévia",
        source: "Open Library",
        url,
        coverUrl,
        year: typeof doc.first_publish_year === "number" ? doc.first_publish_year : undefined,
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
          : "Acervo Público";
      const formatsRaw: string[] = Array.isArray(doc.format) ? doc.format : [];
      const foundFormats: string[] = [];
      if (formatsRaw.some((f) => /pdf/i.test(f))) foundFormats.push("PDF");
      if (formatsRaw.some((f) => /epub/i.test(f))) foundFormats.push("EPUB");
      const rawLang = Array.isArray(doc.language) ? String(doc.language[0]) : doc.language ? String(doc.language) : "";
      const lang = /por|portug/i.test(rawLang)
        ? "PT"
        : rawLang
          ? rawLang.slice(0, 2).toUpperCase()
          : undefined;
      const yearNum = doc.year ? parseInt(String(doc.year), 10) : undefined;
      const identifier = encodeURIComponent(String(doc.identifier));

      pushUnique({
        id: `ia-${doc.identifier}`,
        title: titleStr.trim(),
        author: creatorStr.trim(),
        format: foundFormats.length > 0 ? foundFormats.join(", ") : "PDF / Leitura Online",
        source: "Internet Archive",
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
        typeof book.formats?.["application/epub+zip"] === "string"
          ? book.formats["application/epub+zip"]
          : undefined;
      const pdfUrl =
        typeof book.formats?.["application/pdf"] === "string"
          ? book.formats["application/pdf"]
          : undefined;
      const txtUrl =
        typeof book.formats?.["text/plain; charset=utf-8"] === "string"
          ? book.formats["text/plain; charset=utf-8"]
          : typeof book.formats?.["text/plain"] === "string"
            ? book.formats["text/plain"]
            : typeof book.formats?.["text/plain; charset=us-ascii"] === "string"
              ? book.formats["text/plain; charset=us-ascii"]
              : undefined;

      if (epubUrl) availableFormats.push("EPUB");
      if (pdfUrl) availableFormats.push("PDF");
      if (txtUrl) availableFormats.push("TXT");

      const preferredDownloadUrl = epubUrl || pdfUrl || txtUrl;
      const preferredExt = epubUrl ? "epub" : pdfUrl ? "pdf" : txtUrl ? "txt" : undefined;

      const author =
        Array.isArray(book.authors) && book.authors.length > 0
          ? String(book.authors[0].name)
          : "Domínio Público";
      const langs: string[] = Array.isArray(book.languages) ? book.languages : [];
      const lang = langs.includes("pt")
        ? "PT"
        : langs[0]
          ? String(langs[0]).slice(0, 2).toUpperCase()
          : undefined;

      pushUnique({
        id: `gx-${book.id}`,
        title: String(book.title).trim(),
        author,
        format: availableFormats.length > 0 ? availableFormats.join(", ") : "EPUB, HTML",
        source: "Project Gutenberg",
        url: `https://www.gutenberg.org/ebooks/${book.id}`,
        downloadUrl: preferredDownloadUrl,
        downloadExt: preferredExt,
        coverUrl: book.formats?.["image/jpeg"] || undefined,
        language: lang,
        directAccess: true,
      });
    }
  }

  for (const item of gutenbergDirectResults) {
    pushUnique(item);
  }

  combined.sort((a, b) => scoreBookResult(b, normQuery) - scoreBookResult(a, normQuery));

  if (bookSearchCache.size >= 80) {
    const oldestKey = bookSearchCache.keys().next().value;
    if (oldestKey) bookSearchCache.delete(oldestKey);
  }
  bookSearchCache.set(cacheKey, {
    expiresAt: Date.now() + BOOK_SEARCH_CACHE_TTL_MS,
    results: combined,
  });

  res.json({ results: filterBySource(combined) });
});

app.get("/api/books/resolve-file", async (req, res) => {
  const rawUrl = typeof req.query.url === "string" ? req.query.url.trim() : "";
  if (!rawUrl) {
    return res.status(400).json({ error: "URL do livro não informada." });
  }

  try {
    const safeUrl = await assertSafeEbookUrl(rawUrl);
    const directExt = inferExtFromUrl(safeUrl.toString());
    if (directExt) {
      return res.json({
        directUrl: safeUrl.toString(),
        ext: directExt,
        externalUrl: safeUrl.toString(),
      });
    }

    const host = safeUrl.hostname.toLowerCase();

    // Resolve Internet Archive item page -> best EPUB / PDF / TXT file
    if (host.endsWith("archive.org")) {
      const match = /\/(?:details|download)\/([^/?#]+)/i.exec(safeUrl.pathname);
      if (match?.[1]) {
        const identifier = decodeURIComponent(match[1]);
        const metaData = await fetchJsonWithTimeout(
          `https://archive.org/metadata/${encodeURIComponent(identifier)}`,
          5500
        );
        const files: Array<{ name?: string; format?: string; size?: string; private?: string }> =
          Array.isArray(metaData?.files) ? metaData.files : [];

        const isUsable = (f: { name?: string; private?: string }) => {
          if (!f?.name || f.private === "true") return false;
          const n = f.name.toLowerCase();
          if (n.endsWith("_meta.xml") || n.endsWith("_files.xml") || n.endsWith(".sqlite")) return false;
          return true;
        };

        const epubFile = files.find((f) => isUsable(f) && f.name!.toLowerCase().endsWith(".epub"));
        const pdfFile = files.find(
          (f) =>
            isUsable(f) &&
            f.name!.toLowerCase().endsWith(".pdf") &&
            !f.name!.toLowerCase().includes("_bw.pdf")
        ) || files.find((f) => isUsable(f) && f.name!.toLowerCase().endsWith(".pdf"));
        const txtFile = files.find(
          (f) =>
            isUsable(f) &&
            (f.name!.toLowerCase().endsWith("_djvu.txt") || f.name!.toLowerCase().endsWith(".txt"))
        );

        const picked = epubFile || pdfFile || txtFile;
        if (picked?.name) {
          const ext = inferExtFromUrl(picked.name) || "pdf";
          return res.json({
            directUrl: `https://archive.org/download/${encodeURIComponent(identifier)}/${encodeURIComponent(picked.name)}`,
            ext,
            filename: picked.name.split("/").pop(),
            externalUrl: safeUrl.toString(),
          });
        }
      }
    }

    // Resolve Project Gutenberg item page -> direct EPUB
    if (host.endsWith("gutenberg.org")) {
      const match = /\/ebooks\/(\d+)/i.exec(safeUrl.pathname);
      if (match?.[1]) {
        const bookId = match[1];
        return res.json({
          directUrl: `https://www.gutenberg.org/ebooks/${bookId}.epub.images`,
          ext: "epub",
          externalUrl: safeUrl.toString(),
        });
      }
    }

    // Resolve Ocean of PDF article page if reachable without Cloudflare challenge
    if (host.endsWith("oceanofpdf.com") && !safeUrl.searchParams.has("s")) {
      try {
        const { response } = await fetchSafeWithRedirects(safeUrl.toString(), 4000, {
          "User-Agent":
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        });
        if (response.ok) {
          const html = await response.text();
          const directFileMatch = /href="(https?:\/\/[^"]+\.(?:epub|pdf)(?:\?[^"]*)?)"/i.exec(html);
          if (directFileMatch?.[1]) {
            const candidate = directFileMatch[1];
            try {
              const safeCandidate = await assertSafeEbookUrl(candidate);
              const ext = inferExtFromUrl(safeCandidate.toString()) || "pdf";
              return res.json({
                directUrl: safeCandidate.toString(),
                ext,
                externalUrl: safeUrl.toString(),
              });
            } catch {
              // Ignore untrusted redirect/link
            }
          }
        }
      } catch {
        // Fall through to external page
      }
    }

    return res.json({
      directUrl: null,
      ext: null,
      externalUrl: safeUrl.toString(),
    });
  } catch (err: any) {
    return res.status(400).json({
      error: err?.message || "URL inválida para resolução do arquivo.",
    });
  }
});

app.get("/api/books/download", async (req, res) => {
  const rawUrl = typeof req.query.url === "string" ? req.query.url.trim() : "";
  const requestedFilename = typeof req.query.filename === "string" ? req.query.filename.trim() : "";
  if (!rawUrl) {
    return res.status(400).json({ error: "URL do arquivo não informada." });
  }

  try {
    const { response, finalUrl } = await fetchSafeWithRedirects(rawUrl, 25000);
    if (!response.ok) {
      return res.status(response.status === 404 ? 404 : 502).json({
        error: `Não foi possível baixar o arquivo (${response.status}).`,
      });
    }

    const contentType = (response.headers.get("content-type") || "application/octet-stream").toLowerCase();
    if (contentType.includes("text/html") && !finalUrl.toLowerCase().endsWith(".txt")) {
      return res.status(422).json({
        error: "O link retornou uma página HTML em vez de um arquivo EPUB, PDF ou TXT.",
      });
    }

    const maxBytes = 50 * 1024 * 1024;
    const contentLengthHeader = Number(response.headers.get("content-length") || "0");
    if (Number.isFinite(contentLengthHeader) && contentLengthHeader > maxBytes) {
      return res.status(413).json({ error: "O arquivo excede o limite de 50 MB." });
    }

    const arrayBuf = await response.arrayBuffer();
    const buf = Buffer.from(arrayBuf);
    if (buf.length > maxBytes) {
      return res.status(413).json({ error: "O arquivo excede o limite de 50 MB." });
    }
    if (buf.length < 64) {
      return res.status(502).json({ error: "Arquivo vazio ou incompleto." });
    }

    const inferredExt =
      inferExtFromUrl(finalUrl) ||
      (contentType.includes("epub")
        ? "epub"
        : contentType.includes("pdf")
          ? "pdf"
          : contentType.includes("text/plain")
            ? "txt"
            : "epub");
    const safeFilename = sanitizeDownloadFilename(requestedFilename || "livro", inferredExt);

    res.setHeader("Content-Type", contentType);
    res.setHeader("Content-Length", String(buf.length));
    res.setHeader("Content-Disposition", `attachment; filename="${safeFilename}"`);
    return res.send(buf);
  } catch (err: any) {
    return res.status(400).json({
      error: err?.message || "Falha ao baixar o arquivo.",
    });
  }
});

app.post("/api/tts", async (req, res) => {
  try {
    const rawText = typeof req.body?.text === "string" ? req.body.text.trim() : "";
    if (!rawText) {
      return res.status(400).json({ error: "Texto vazio para síntese de voz." });
    }

    const text = sanitizeSpeakableText(rawText).slice(0, 1000);
    if (!/[a-zA-Z0-9\u00C0-\u024F]/.test(text)) {
      return res.status(400).json({ error: "Trecho sem texto falável para síntese de voz." });
    }
    const requestedVoice =
      typeof req.body?.voice === "string" && req.body.voice.trim()
        ? req.body.voice.trim()
        : "pt-BR-AntonioNeural";

    if (!ALLOWED_EDGE_VOICE_IDS.has(requestedVoice)) {
      return res.status(400).json({
        error: "Voz não suportada. Use Antônio, Francisca ou Thalita.",
      });
    }

    const rateNum =
      typeof req.body?.rate === "number" && Number.isFinite(req.body.rate)
        ? Math.min(3.0, Math.max(0.5, req.body.rate))
        : 1.0;
    const ratePct = Math.round((rateNum - 1.0) * 100);

    const pitchNum =
      typeof req.body?.pitch === "number" && Number.isFinite(req.body.pitch)
        ? Math.min(2.0, Math.max(0.5, req.body.pitch))
        : 1.0;
    const effectivePitchPct =
      requestedVoice === "pt-BR-AntonioNeural"
        ? 0
        : Math.round((pitchNum - 1.0) * 50);

    const priority: EdgePriority =
      req.body?.priority === "prefetch" ? "prefetch" : "live";

    const cacheKey = `${requestedVoice}|${ratePct}|${effectivePitchPct}|${text}`;
    const cached = ttsCache.get(cacheKey);
    if (cached) {
      res.setHeader("Content-Type", "audio/mpeg");
      res.setHeader("Content-Length", cached.length.toString());
      res.setHeader("Cache-Control", "public, max-age=86400");
      return res.send(cached);
    }

    let pendingPromise = ttsInFlight.get(cacheKey);
    if (!pendingPromise) {
      // Strictly use requested Microsoft Edge TTS voice — NEVER substitute another voice
      pendingPromise = synthesizeWithEdgeTtsRetry(
        text,
        requestedVoice,
        ratePct,
        effectivePitchPct,
        priority
      );
      ttsInFlight.set(cacheKey, pendingPromise);
    }

    let audioBuffer: Buffer;
    try {
      audioBuffer = await pendingPromise;
    } finally {
      ttsInFlight.delete(cacheKey);
    }

    setTtsCache(cacheKey, audioBuffer);
    res.setHeader("Content-Type", "audio/mpeg");
    res.setHeader("Content-Length", audioBuffer.length.toString());
    res.setHeader("Cache-Control", "public, max-age=86400");
    return res.send(audioBuffer);
  } catch (err: any) {
    const requestedVoiceLabel =
      CURATED_NEURAL_VOICES.find((v) => v.id === req.body?.voice)?.name || "selecionada";
    console.warn(
      "[/api/tts] Edge TTS unavailable after retries:",
      (err as Error)?.message || err
    );
    res.setHeader("Retry-After", "2");
    return res.status(502).json({
      error: `A voz ${requestedVoiceLabel} está instável ou indisponível no momento. Tente novamente ou escolha outra voz.`,
    });
  }
});

const LANGUAGE_CODE_MAP: Record<string, string> = {
  pt: "pt",
  "pt-br": "pt",
  "portugues": "pt",
  "portuguese": "pt",
  en: "en",
  "en-us": "en",
  "english": "en",
  "ingles": "en",
  es: "es",
  "espanol": "es",
  "espanhol": "es",
  "spanish": "es",
  fr: "fr",
  "francais": "fr",
  "frances": "fr",
  "french": "fr",
  it: "it",
  "italiano": "it",
  "italian": "it",
  de: "de",
  "deutsch": "de",
  "alemao": "de",
  "german": "de",
};

function resolveTargetLangCode(raw: string): string {
  const norm = normalizeText(raw || "pt");
  return LANGUAGE_CODE_MAP[norm] || (norm.length >= 2 ? norm.slice(0, 2) : "pt");
}

function splitTextIntoTranslateChunks(text: string, maxLen = 3600): string[] {
  if (text.length <= maxLen) return [text];
  const chunks: string[] = [];
  const paragraphs = text.split(/(\n{2,})/);
  let current = "";

  const pushCurrent = () => {
    if (current) {
      chunks.push(current);
      current = "";
    }
  };

  for (const part of paragraphs) {
    if (!part) continue;
    if (current.length + part.length <= maxLen) {
      current += part;
      continue;
    }
    pushCurrent();
    if (part.length <= maxLen) {
      current = part;
      continue;
    }
    // Split oversized paragraph by sentence boundaries
    const sentences = part.split(/(?<=[.!?…])\s+/);
    let sentBuf = "";
    for (const s of sentences) {
      if ((sentBuf ? sentBuf.length + 1 : 0) + s.length <= maxLen) {
        sentBuf = sentBuf ? `${sentBuf} ${s}` : s;
      } else {
        if (sentBuf) chunks.push(sentBuf);
        if (s.length <= maxLen) {
          sentBuf = s;
        } else {
          // Hard split very long unbroken string
          for (let i = 0; i < s.length; i += maxLen) {
            chunks.push(s.slice(i, i + maxLen));
          }
          sentBuf = "";
        }
      }
    }
    if (sentBuf) current = sentBuf;
  }
  pushCurrent();
  return chunks.length > 0 ? chunks : [text];
}

const translateCache = new Map<string, string>();
const translateInFlight = new Map<string, Promise<string>>();
const MAX_TRANSLATE_CACHE = 400;
const MAX_TRANSLATE_UPSTREAM_CONCURRENCY = 8;
let translateUpstreamActive = 0;
const translateUpstreamWaiters: Array<() => void> = [];

async function withTranslateUpstreamSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (translateUpstreamActive >= MAX_TRANSLATE_UPSTREAM_CONCURRENCY) {
    // A vaga é transferida direto para quem esperava, sem abrir janela
    // para outra chamada furar o limite.
    await new Promise<void>((resolve) => translateUpstreamWaiters.push(resolve));
  } else {
    translateUpstreamActive += 1;
  }
  try {
    return await fn();
  } finally {
    const next = translateUpstreamWaiters.shift();
    if (next) next();
    else translateUpstreamActive -= 1;
  }
}

function setTranslateCache(key: string, val: string) {
  if (translateCache.has(key)) {
    translateCache.delete(key);
  } else if (translateCache.size >= MAX_TRANSLATE_CACHE) {
    const oldest = translateCache.keys().next().value;
    if (oldest) translateCache.delete(oldest);
  }
  translateCache.set(key, val);
}

async function callGoogleTranslateGtx(chunk: string, tl: string): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(tl)}&dt=t`;
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
        "User-Agent": "Mozilla/5.0",
      },
      body: new URLSearchParams({ q: chunk }),
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`GTX HTTP ${res.status}`);
    }
    const data = await res.json();
    if (!Array.isArray(data?.[0])) {
      throw new Error("GTX invalid response");
    }
    return data[0]
      .map((seg: any) => (Array.isArray(seg) && typeof seg[0] === "string" ? seg[0] : ""))
      .join("");
  } finally {
    clearTimeout(timer);
  }
}

async function callGoogleTranslateClients5(chunk: string, tl: string): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const url = `https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=auto&tl=${encodeURIComponent(tl)}`;
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
        "User-Agent": "Mozilla/5.0",
      },
      body: new URLSearchParams({ q: chunk }),
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`Clients5 HTTP ${res.status}`);
    }
    const data = await res.json();
    if (Array.isArray(data) && Array.isArray(data[0]) && typeof data[0][0] === "string") {
      return data[0][0];
    }
    if (Array.isArray(data) && typeof data[0] === "string") {
      return data[0];
    }
    throw new Error("Clients5 invalid response");
  } finally {
    clearTimeout(timer);
  }
}

async function translateChunkFreeUncached(chunk: string, tl: string): Promise<string> {
  if (!chunk.trim()) return chunk;
  const cacheKey = crypto.createHash("sha256").update(tl).update("\0").update(chunk).digest("hex");
  const cached = translateCache.get(cacheKey);
  if (cached !== undefined) return cached;

  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const translated = await withTranslateUpstreamSlot(() => callGoogleTranslateGtx(chunk, tl));
      if (translated) {
        setTranslateCache(cacheKey, translated);
        return translated;
      }
    } catch (err) {
      lastErr = err;
    }
    try {
      const translated = await withTranslateUpstreamSlot(() => callGoogleTranslateClients5(chunk, tl));
      if (translated) {
        setTranslateCache(cacheKey, translated);
        return translated;
      }
    } catch (err) {
      lastErr = err;
    }
    if (attempt === 0) {
      await new Promise((r) => setTimeout(r, 350));
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error("Falha ao traduzir texto.");
}

async function translateChunkFree(chunk: string, tl: string): Promise<string> {
  const key = crypto.createHash("sha256").update(tl).update("\0").update(chunk).digest("hex");
  const inFlight = translateInFlight.get(key);
  if (inFlight) return inFlight;
  const promise = translateChunkFreeUncached(chunk, tl).finally(() => {
    translateInFlight.delete(key);
  });
  translateInFlight.set(key, promise);
  return promise;
}

async function translateTextFree(text: string, tl: string): Promise<string> {
  if (!text || !text.trim()) return text;
  const chunks = splitTextIntoTranslateChunks(text, 3600);
  const out = await mapWithConcurrency(chunks, 3, (chunk) =>
    translateChunkFree(chunk, tl)
  );
  return out.join("");
}

function cleanSynopsisText(raw: string, maxChars = 420): string {
  let s = raw
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[*_`#>]+/g, "")
    .replace(/\(\s*ouça[^)]*\)/gi, "")
    .replace(/\s+/g, " ")
    .trim();

  // Drop trailing "Contains:" / "----------" / source notes from Open Library
  const cutIdx = s.search(/\b(Contains:|Preceded by:|Followed by:|Source:|From Wikipedia)\b/i);
  if (cutIdx > 80) {
    s = s.slice(0, cutIdx).trim();
  }

  if (s.length <= maxChars) return s;
  const clipped = s.slice(0, maxChars);
  const lastPeriod = Math.max(clipped.lastIndexOf(". "), clipped.lastIndexOf("! "), clipped.lastIndexOf("? "));
  if (lastPeriod > 140) {
    return clipped.slice(0, lastPeriod + 1).trim();
  }
  const lastSpace = clipped.lastIndexOf(" ");
  return `${(lastSpace > 100 ? clipped.slice(0, lastSpace) : clipped).trim()}…`;
}

const TITLE_STOPWORDS = new Set([
  "o", "a", "os", "as", "de", "do", "da", "dos", "das", "e", "em", "no", "na", "nos", "nas",
  "um", "uma", "uns", "umas", "por", "para", "com", "sem", "sob", "sobre",
  "the", "of", "and", "to", "in", "on", "at", "for", "with", "an", "by", "from",
]);

function cleanAuthorForMatch(raw?: string): string {
  const cleaned = (raw || "").trim();
  if (!cleaned) return "";
  const norm = normalizeText(cleaned);
  if (
    !norm ||
    norm.length < 2 ||
    /^(desconhecido|autor desconhecido|anonimo|anonymous|unknown|n\/a|sem autor|diversos|varios)$/.test(norm)
  ) {
    return "";
  }
  return cleaned;
}

function stripTitleNoise(raw: string): string {
  return raw
    .replace(/\s*\([^)]*(?:livro|romance|novel|book|série|serie|trilogia|pt-?br|epub|pdf|vol\.?|volume|edi[çc][ãa]o)[^)]*\)\s*/gi, " ")
    .replace(/\s*\[[^\]]*\]\s*/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function getSignificantTokens(text: string): string[] {
  return normalizeText(text)
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !TITLE_STOPWORDS.has(t));
}

function getCoreTitle(text: string): string {
  const stripped = stripTitleNoise(text);
  return stripped.split(/\s*[:—–]\s*/)[0]?.trim() || stripped;
}

function matchesExactTitle(candidateTitle: string, targetTitle: string): boolean {
  const normCandFull = normalizeText(stripTitleNoise(candidateTitle)).replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
  const normTargetFull = normalizeText(stripTitleNoise(targetTitle)).replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
  if (!normCandFull || !normTargetFull) return false;
  if (normCandFull === normTargetFull) return true;

  const normCandCore = normalizeText(getCoreTitle(candidateTitle)).replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
  const normTargetCore = normalizeText(getCoreTitle(targetTitle)).replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
  if (normCandCore && normTargetCore && normCandCore === normTargetCore) return true;

  const candTokens = getSignificantTokens(getCoreTitle(candidateTitle));
  const targetTokens = getSignificantTokens(getCoreTitle(targetTitle));
  if (candTokens.length === 0 || targetTokens.length === 0) return false;

  const candSet = new Set(candTokens);
  const targetHits = targetTokens.filter((t) => candSet.has(t)).length;
  // Require every significant token of short titles (or >= 85% for longer titles)
  const requiredHits = targetTokens.length <= 3 ? targetTokens.length : Math.ceil(targetTokens.length * 0.85);
  if (targetHits < requiredHits) return false;

  // Reject candidates with extra defining words (e.g. "Alice no País das Maravilhas" for "Alice")
  const extraTokens = candTokens.filter((t) => !targetTokens.includes(t));
  if (targetTokens.length === 1 && extraTokens.length > 0) return false;
  if (extraTokens.length > 1) return false;
  if (extraTokens.length === 1 && candTokens.length > targetTokens.length + 1) return false;

  return true;
}

function getAuthorTokens(author: string): string[] {
  return normalizeText(author)
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !["de", "do", "da", "dos", "das", "jr", "sr", "filho", "neto", "von", "van"].includes(t));
}

function authorMatchesText(text: string, author: string): boolean {
  const clean = cleanAuthorForMatch(author);
  if (!clean) return true;
  const tokens = getAuthorTokens(clean);
  if (tokens.length === 0) return true;
  const normText = ` ${normalizeText(text).replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim()} `;

  if (tokens.length === 1) {
    return normText.includes(` ${tokens[0]} `);
  }
  const surname = tokens[tokens.length - 1];
  const firstName = tokens[0];
  // Require exact surname match; if surname is short/common, also require first name
  const hasSurname = normText.includes(` ${surname} `);
  const hasFirst = normText.includes(` ${firstName} `);
  if (!hasSurname) return false;
  if (surname.length <= 5) return hasFirst;
  // Prefer both, or full surname match when surname is distinctive (>= 6 chars)
  return hasFirst || hasSurname;
}

function authorMatchesList(candidateAuthors: string[], targetAuthor: string): boolean {
  const clean = cleanAuthorForMatch(targetAuthor);
  if (!clean) return true;
  if (!Array.isArray(candidateAuthors) || candidateAuthors.length === 0) return false;
  return candidateAuthors.some((cand) => {
    const candTokens = getAuthorTokens(cand);
    const targetTokens = getAuthorTokens(clean);
    if (candTokens.length === 0 || targetTokens.length === 0) return false;
    const surname = targetTokens[targetTokens.length - 1];
    const first = targetTokens[0];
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

interface BookSummaryCacheEntry {
  expiresAt: number;
  payload: {
    summary: string | null;
    title?: string;
    subtitle?: string;
    source?: string;
  };
}

const bookSummaryCache = new Map<string, BookSummaryCacheEntry>();
const BOOK_SUMMARY_TTL_MS = 30 * 60 * 1000;

async function fetchWikipediaSummary(
  lang: "pt" | "en",
  titleQuery: string,
  author: string
): Promise<{ title: string; extract: string } | null> {
  const cleanAuthor = cleanAuthorForMatch(author);
  const searchTerm = cleanAuthor
    ? lang === "pt"
      ? `"${titleQuery}" "${cleanAuthor}" livro`
      : `"${titleQuery}" "${cleanAuthor}" novel book`
    : lang === "pt"
      ? `${titleQuery} livro`
      : `${titleQuery} book novel`;
  const searchUrl = `https://${lang}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
    searchTerm
  )}&format=json&srlimit=5`;

  const searchData = await fetchJsonWithTimeout(searchUrl, 3800);
  const candidates: Array<{ title?: string; snippet?: string }> = Array.isArray(searchData?.query?.search)
    ? searchData.query.search
    : [];

  for (const cand of candidates) {
    const title = cand?.title ? String(cand.title) : "";
    if (!title || !matchesExactTitle(title, titleQuery)) continue;
    const summaryUrl = `https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title)}`;
    const sum = await fetchJsonWithTimeout(summaryUrl, 3800);
    if (!sum || sum.type === "disambiguation" || typeof sum.extract !== "string") continue;
    const extract = sum.extract.trim();
    if (extract.length < 60) continue;
    const descText = String(sum.description || "");
    if (!isLikelyBookSummary(extract) && !isLikelyBookSummary(descText)) {
      continue;
    }
    if (/(filme|film|telenovela|miniss[eé]rie|s[eé]rie de tv|romance gr[aá]fico|graphic novel|banda desenhada|quadrinho|pe[çc]a de teatro|[oó]pera|musical|video game|jogo eletr[oô]nico)/i.test(
      `${title} ${descText} ${extract.slice(0, 120)}`
    )) {
      continue;
    }
    if (cleanAuthor && !authorMatchesText(`${extract} ${descText}`, cleanAuthor)) {
      continue;
    }
    return {
      title: String(sum.title || title),
      extract,
    };
  }
  return null;
}

async function fetchOpenLibrarySummary(
  titleQuery: string,
  author: string
): Promise<{ title: string; author?: string; extract: string } | null> {
  const cleanAuthor = cleanAuthorForMatch(author);
  const searchParams = new URLSearchParams({
    title: titleQuery,
    limit: "6",
    fields: "key,title,author_name,first_publish_year",
  });
  if (cleanAuthor) {
    searchParams.set("author", cleanAuthor);
  }
  const searchData = await fetchJsonWithTimeout(
    `https://openlibrary.org/search.json?${searchParams.toString()}`,
    3800
  );
  const docs: any[] = Array.isArray(searchData?.docs) ? searchData.docs : [];
  for (const doc of docs) {
    if (!doc?.key || !doc?.title) continue;
    if (!matchesExactTitle(String(doc.title), titleQuery)) continue;
    const docAuthors: string[] = Array.isArray(doc.author_name)
      ? doc.author_name.map((a: unknown) => String(a))
      : [];
    if (cleanAuthor && !authorMatchesList(docAuthors, cleanAuthor)) continue;

    const workData = await fetchJsonWithTimeout(`https://openlibrary.org${doc.key}.json`, 3500);
    const rawDesc =
      typeof workData?.description === "string"
        ? workData.description
        : typeof workData?.description?.value === "string"
          ? workData.description.value
          : "";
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

app.get("/api/books/summary", async (req, res) => {
  const rawQuery = typeof req.query.q === "string" ? req.query.q.trim() : "";
  const rawAuthor = cleanAuthorForMatch(typeof req.query.author === "string" ? req.query.author : "");
  if (rawQuery.length < 2) {
    return res.json({ summary: null });
  }

  const cacheKey = `v2:${normalizeText(rawQuery)}|${normalizeText(rawAuthor)}`;
  const cached = bookSummaryCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return res.json(cached.payload);
  }

  try {
    const [wikiPt, openLib] = await Promise.all([
      fetchWikipediaSummary("pt", rawQuery, rawAuthor),
      fetchOpenLibrarySummary(rawQuery, rawAuthor),
    ]);

    let payload: BookSummaryCacheEntry["payload"] = { summary: null };

    if (wikiPt) {
      payload = {
        summary: cleanSynopsisText(wikiPt.extract, 420),
        title: wikiPt.title,
        subtitle: rawAuthor || undefined,
        source: "Google & Wikipedia",
      };
    } else if (openLib) {
      let text = cleanSynopsisText(openLib.extract, 460);
      try {
        const isAlreadyPt = /\b(é um|é uma|foi|livro|história|romance|autor|publicado|mundo|vida|após|sobre|quando)\b/i.test(text);
        if (!isAlreadyPt) {
          text = await translateTextFree(text, "pt");
        }
      } catch {
        // Keep original text if translation fails
      }
      payload = {
        summary: cleanSynopsisText(text, 420),
        title: openLib.title,
        subtitle: openLib.author || rawAuthor || undefined,
        source: "Open Library",
      };
    } else {
      const wikiEn = await fetchWikipediaSummary("en", rawQuery, rawAuthor);
      if (wikiEn) {
        let text = cleanSynopsisText(wikiEn.extract, 460);
        try {
          text = await translateTextFree(text, "pt");
        } catch {
          // Keep original text
        }
        payload = {
          summary: cleanSynopsisText(text, 420),
          title: wikiEn.title,
          subtitle: rawAuthor || undefined,
          source: "Google & Wikipedia",
        };
      } else if (apiKey && ai) {
        try {
          const authorClause = rawAuthor
            ? ` do autor EXATO "${rawAuthor}"`
            : " (sem autor informado — só responda se houver um único livro inequívoco)";
          const interaction = await Promise.race([
            ai.interactions.create({
              model: "gemini-helium",
              input: `Verifique se existe o livro com título EXATO "${rawQuery}"${authorClause}.
Regras obrigatórias:
1. Confirme título E autor juntos antes de responder.
2. NUNCA use a sinopse de outro livro com nome parecido ou de outro autor (exemplo: "Alice" de Joseph Delaney NÃO é "Alice no País das Maravilhas" de Lewis Carroll).
3. Se você não tiver certeza absoluta da sinopse desse livro exato com esse autor exato, responda APENAS: NENHUM.
4. Caso tenha certeza absoluta, escreva uma sinopse curta sem spoilers (2 a 3 frases, máximo 380 caracteres) em português.`,
              system_instruction:
                "Retorne apenas o texto da sinopse sem spoilers ou exatamente a palavra NENHUM. Nunca invente nem misture livros de autores diferentes.",
              generation_config: { thinking_level: "minimal" },
              store: false,
            }),
            new Promise<never>((_resolve, reject) =>
              setTimeout(() => reject(new Error("Synopsis fallback timeout")), 5000)
            ),
          ]);
          const out = interaction.output_text?.trim() || "";
          if (out && out.toUpperCase() !== "NENHUM" && !/^nenhum\b/i.test(out) && out.length >= 25) {
            payload = {
              summary: cleanSynopsisText(out, 420),
              title: rawQuery,
              subtitle: rawAuthor || undefined,
              source: "Google Gemini",
            };
          }
        } catch {
          // Silently skip Gemini fallback when rate limited
        }
      }
    }

    if (bookSummaryCache.size >= 160) {
      const oldest = bookSummaryCache.keys().next().value;
      if (oldest) bookSummaryCache.delete(oldest);
    }
    bookSummaryCache.set(cacheKey, {
      expiresAt: Date.now() + BOOK_SUMMARY_TTL_MS,
      payload,
    });

    return res.json(payload);
  } catch (err) {
    console.warn("[/api/books/summary] Error:", (err as Error)?.message || err);
    return res.json({ summary: null });
  }
});

app.post("/api/translate", async (req, res) => {
  try {
    const targetLanguage =
      typeof req.body?.targetLanguage === "string" && req.body.targetLanguage.trim()
        ? req.body.targetLanguage.trim()
        : "Português";
    const tl = resolveTargetLangCode(targetLanguage);

    const incomingGlossary: Array<{ name: string; gender: string; notes?: string }> = Array.isArray(req.body?.glossary)
      ? req.body.glossary
          .filter((g: any) => g && typeof g.name === "string" && typeof g.gender === "string")
          .slice(-60)
      : [];

    const isBatch = Array.isArray(req.body?.pages);
    const pagesInput: string[] = isBatch
      ? req.body.pages.slice(0, 8).map((p: any) => (typeof p === "string" ? p.slice(0, 60000) : ""))
      : [typeof req.body?.text === "string" ? req.body.text.slice(0, 60000) : ""];

    if (pagesInput.every((p) => !p.trim())) {
      return res.json(
        isBatch
          ? { translatedPages: pagesInput.map(() => ""), glossary: incomingGlossary }
          : { translatedText: "", glossary: incomingGlossary }
      );
    }

    const translatedPages = await Promise.all(
      pagesInput.map((pageText) => (pageText.trim() ? translateTextFree(pageText, tl) : Promise.resolve(pageText)))
    );

    return res.json(
      isBatch
        ? { translatedPages, glossary: incomingGlossary }
        : { translatedText: translatedPages[0] || "", glossary: incomingGlossary }
    );
  } catch (err: any) {
    console.error("[/api/translate] Error:", err?.message || err);
    return res.status(502).json({
      error: "Não foi possível conectar ao Google Tradutor agora. Tente novamente em instantes.",
    });
  }
});

const feedbackRateMap = new Map<string, number[]>();
const FEEDBACK_RATE_WINDOW_MS = 10 * 60 * 1000;
const FEEDBACK_RATE_MAX = 5;

function isFeedbackRateLimited(ip: string): boolean {
  const now = Date.now();
  const prev = (feedbackRateMap.get(ip) || []).filter((ts) => now - ts < FEEDBACK_RATE_WINDOW_MS);
  if (prev.length >= FEEDBACK_RATE_MAX) {
    feedbackRateMap.set(ip, prev);
    return true;
  }
  prev.push(now);
  feedbackRateMap.set(ip, prev);
  return false;
}

app.post("/api/feedback", async (req, res) => {
  try {
    const clientIp = (req.headers["x-forwarded-for"]?.toString().split(",")[0] || req.socket.remoteAddress || "unknown").trim();
    if (isFeedbackRateLimited(clientIp)) {
      return res.status(429).json({ error: "Muitos envios seguidos. Aguarde alguns minutos." });
    }

    const rawMessage = typeof req.body?.message === "string" ? req.body.message.trim() : "";
    if (rawMessage.length < 3) {
      return res.status(400).json({ error: "Escreva uma mensagem um pouco maior antes de enviar." });
    }
    const cleanMessage = rawMessage.slice(0, 2000);

    const rawName = typeof req.body?.firstName === "string" ? req.body.firstName.trim() : "";
    const firstToken = rawName.split(/\s+/)[0] || "";
    const cleanFirstName = firstToken.replace(/[^\p{L}\p{N}'-]/gu, "").slice(0, 40) || "Leitor";

    const recipient = (process.env.FEEDBACK_EMAIL || "contato@yuapps.dpdns.org").trim();
    if (!recipient || !recipient.includes("@")) {
      return res.status(500).json({ error: "Destino de feedback não configurado." });
    }

    const appOrigin = (
      process.env.APP_URL ||
      (typeof req.headers.origin === "string" && /^https?:\/\//.test(req.headers.origin) ? req.headers.origin : "") ||
      "https://ais-pre-xsmosav7u4mgt6tudpfjzl-54786197415.us-east5.run.app"
    ).replace(/\/$/, "");

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    let upstreamRes: Response;
    let rawResp = "";
    try {
      upstreamRes = await fetch(`https://formsubmit.co/ajax/${recipient}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Accept": "application/json",
          "Origin": appOrigin,
          "Referer": `${appOrigin}/`,
        },
        body: JSON.stringify({
          _subject: "Novo feedback - YuBooks",
          _template: "box",
          _captcha: "false",
          _url: `${appOrigin}/`,
          Nome: cleanFirstName,
          Mensagem: cleanMessage,
        }),
        signal: controller.signal,
      });
      rawResp = await upstreamRes.text();
    } finally {
      clearTimeout(timer);
    }

    let parsed: any = null;
    try {
      parsed = rawResp ? JSON.parse(rawResp) : null;
    } catch {
      parsed = null;
    }

    if (!upstreamRes.ok || parsed?.success === false || parsed?.success === 'false') {
      const msg = typeof parsed?.message === "string" ? parsed.message : "Não foi possível enviar o feedback agora.";
      return res.status(502).json({ error: msg });
    }

    const needsActivation =
      typeof parsed?.message === "string" && /activat|confirm/i.test(parsed.message);

    return res.json({
      ok: true,
      needsActivation,
    });
  } catch (err: any) {
    console.error("[/api/feedback] Error:", err?.message || err);
    return res.status(502).json({
      error: "Não foi possível enviar o feedback agora. Tente novamente em instantes.",
    });
  }
});

app.post("/api/assistant/chat", async (req, res) => {
  try {
    const { messages, bookContext } = req.body;
    if (!apiKey || !ai) {
      return res.status(500).json({ error: "O Assistente de IA requer uma chave de API (GEMINI_API_KEY) configurada." });
    }

    const latestMessage = messages[messages.length - 1]?.content || "";
    const conversationHistory = messages.slice(0, -1).map((m: any) => ({
      role: m.role === "user" ? "user" : "model",
      parts: [{ text: m.content }]
    }));

    // Add context from the current book if available
    let systemInstruction = `Você é o Assistente de IA integrado ao YuBooks Reader, um aplicativo de leitura de PDFs e eBooks extremamente sofisticado, moderno e minimalista, inspirado no design do iOS 27 e utilizando o conceito de Liquid Glass na interface.
Sua missão é responder perguntas sobre livros, resumir capítulos, explicar personagens, interpretar histórias, traduzir trechos, explicar palavras difíceis, sanar dúvidas acadêmicas, criar resumos estruturados, mapas mentais textuais, listas de revisão, flashcards e debater temas literários.
Mantenha suas respostas muito bem estruturadas usando markdown elegante, limpo e direto, em português do Brasil. Seja atencioso, inteligente e evite jargões técnicos desnecessários de infraestrutura de TI.`;

    if (bookContext) {
      systemInstruction += `\n\n[CONTEXTO DO LIVRO ATUAL]
Título: ${bookContext.title}
Autor: ${bookContext.author || 'Desconhecido'}
Progresso de Leitura: Página ${bookContext.currentPage} de ${bookContext.totalPages}
${bookContext.textSelection ? `Texto selecionado pelo leitor para análise direta: "${bookContext.textSelection}"` : ""}`;
    }

    // Robust fallback model selection
    const modelsToTry = [
      "gemini-3.5-flash-lite",
      "gemini-2.5-flash",
      "gemini-2.5-pro"
    ];

    let lastError: any = null;
    let reply = "";

    for (const modelName of modelsToTry) {
      try {
        console.log(`[Assistant Chat] Attempting to generate content with model: ${modelName}`);
        const response = await ai.models.generateContent({
          model: modelName,
          contents: [
            ...conversationHistory,
            { role: "user", parts: [{ text: latestMessage }] }
          ],
          config: {
            systemInstruction: systemInstruction,
            temperature: 0.7,
          }
        });

        if (response && response.text) {
          reply = response.text;
          console.log(`[Assistant Chat] Successfully generated content with model: ${modelName}`);
          break;
        }
      } catch (err: any) {
        console.warn(`[Assistant Chat] Error generating content with model ${modelName}:`, err.message || err);
        lastError = err;
      }
    }

    if (!reply) {
      return res.status(500).json({ 
        error: "Não foi possível obter uma resposta de nenhum modelo Gemini do assistente.",
        details: lastError?.message || String(lastError)
      });
    }

    res.json({ reply });
  } catch (err: any) {
    console.error("Erro no chat do assistente:", err);
    res.status(500).json({ error: err.message || "Erro interno ao processar a requisição com Gemini AI." });
  }
});

// Serve Vite in development, static files in production
async function start() {
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on port ${PORT}`);
  });
}

start();
