import type { Request, Response } from "express";
import { Api, TelegramClient } from "telegram";
import { Logger, LogLevel } from "telegram/extensions/Logger";
import { StringSession } from "telegram/sessions";
import fs from "fs";
import path from "path";

const TARGET_CHANNEL_USERNAME = "NOSSABIBLIOTECABR5";
const SEARCH_CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_BOOK_FILE_BYTES = 50 * 1024 * 1024;
const SESSION_FILE_PATH = path.resolve(process.cwd(), "telegram_session.dat");

export interface TelegramBookSearchResult {
  id: string;
  title: string;
  author?: string;
  format: "PDF" | "EPUB";
  sizeBytes: number;
  sizeLabel: string;
  fileName: string;
  coverUrl?: string;
}

interface ChannelBookItem {
  id: string;
  title: string;
  author: string;
  format: "PDF" | "EPUB";
  messageId: number;
  sizeBytes: number;
  sizeLabel: string;
  fileName: string;
  hasThumb: boolean;
}

const searchCache = new Map<string, { expiresAt: number; results: TelegramBookSearchResult[] }>();
const messageStore = new Map<number, Api.Message>();
const authFlowMap = new Map<string, { client: TelegramClient; phoneCodeHash: string; phoneNumber: string }>();

let sharedClient: TelegramClient | null = null;
let activeSessionString = process.env.TELEGRAM_SESSION || "";
try {
  if (!activeSessionString && fs.existsSync(SESSION_FILE_PATH)) {
    activeSessionString = fs.readFileSync(SESSION_FILE_PATH, "utf-8").trim();
  }
} catch {}
let cachedChannelEntity: Api.TypeInputPeer | null = null;

// Fallback apiId & apiHash defaults for user convenience so they only need phone number & code
const DEFAULT_API_ID = 2040;
const DEFAULT_API_HASH = "b18441a1ff607e10a989891a5462e627";

function getApiCredentials(): { apiId: number; apiHash: string } {
  const envId = Number.parseInt(process.env.TELEGRAM_API_ID || "", 10);
  const apiId = Number.isFinite(envId) && envId > 0 ? envId : DEFAULT_API_ID;
  const apiHash = (process.env.TELEGRAM_API_HASH || "").trim() || DEFAULT_API_HASH;
  return { apiId, apiHash };
}

export function isTelegramConfigured(): boolean {
  if (!activeSessionString && fs.existsSync(SESSION_FILE_PATH)) {
    try {
      activeSessionString = fs.readFileSync(SESSION_FILE_PATH, "utf-8").trim();
    } catch {}
  }
  return activeSessionString.length > 10;
}

export class TelegramConfigError extends Error {
  readonly statusCode = 503;
  readonly code = "TELEGRAM_NOT_CONFIGURED";
  constructor(message: string) {
    super(message);
  }
}

function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "1,4 MB";
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${Math.round(kb)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(1).replace(".", ",")} MB`;
}

function sanitizeFileName(raw: string, ext: "pdf" | "epub", fallbackId: number): string {
  const cleaned = raw
    .replace(/[/\\?%*:|"<>]/g, " ")
    .replace(/[\x00-\x1f\x7f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
  if (!cleaned) return `livro-${fallbackId}.${ext}`;
  const lower = cleaned.toLowerCase();
  if (lower.endsWith(`.${ext}`)) return cleaned;
  return `${cleaned.replace(/\.(pdf|epub)$/i, "")}.${ext}`;
}

async function getConnectedClient(): Promise<{
  client: TelegramClient;
  channelEntity: Api.TypeInputPeer;
}> {
  if (!activeSessionString && fs.existsSync(SESSION_FILE_PATH)) {
    try {
      activeSessionString = fs.readFileSync(SESSION_FILE_PATH, "utf-8").trim();
    } catch {}
  }
  if (!activeSessionString) {
    throw new TelegramConfigError("Faça login com seu Telegram para acessar o acervo do canal.");
  }

  if (sharedClient && sharedClient.connected && cachedChannelEntity) {
    return { client: sharedClient, channelEntity: cachedChannelEntity };
  }

  const { apiId, apiHash } = getApiCredentials();
  const client = new TelegramClient(new StringSession(activeSessionString), apiId, apiHash, {
    connectionRetries: 3,
    baseLogger: new Logger(LogLevel.ERROR),
  });

  await client.connect();
  const authorized = await client.checkAuthorization();
  if (!authorized) {
    throw new TelegramConfigError("Sessão do Telegram expirou. Faça login novamente.");
  }

  const channelEntity = await client.getInputEntity(TARGET_CHANNEL_USERNAME);
  sharedClient = client;
  cachedChannelEntity = channelEntity;
  return { client, channelEntity };
}

// Interactive Telegram Auth Flow Endpoints
export async function handleTelegramSendCode(req: Request, res: Response): Promise<void> {
  const phoneNumber = typeof req.body?.phoneNumber === "string" ? req.body.phoneNumber.trim() : "";
  if (!phoneNumber || phoneNumber.length < 8) {
    res.status(400).json({ error: "Número de telefone inválido." });
    return;
  }

  try {
    const { apiId, apiHash } = getApiCredentials();
    const client = new TelegramClient(new StringSession(""), apiId, apiHash, {
      connectionRetries: 3,
      baseLogger: new Logger(LogLevel.ERROR),
    });
    await client.connect();

    const { phoneCodeHash } = await client.sendCode(
      {
        apiId,
        apiHash,
      },
      phoneNumber,
      false
    );

    const flowId = Math.random().toString(36).slice(2, 12);
    authFlowMap.set(flowId, { client, phoneCodeHash, phoneNumber });

    res.json({ ok: true, flowId });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || "Não foi possível enviar o código para o telefone." });
  }
}

export async function handleTelegramSignIn(req: Request, res: Response): Promise<void> {
  const flowId = typeof req.body?.flowId === "string" ? req.body.flowId.trim() : "";
  const phoneCode = typeof req.body?.phoneCode === "string" ? req.body.phoneCode.trim() : "";
  const password = typeof req.body?.password === "string" ? req.body.password.trim() : undefined;

  const flow = authFlowMap.get(flowId);
  if (!flow) {
    res.status(400).json({ error: "Sessão de login expirada. Solicite o código novamente." });
    return;
  }

  try {
    const { client, phoneNumber, phoneCodeHash } = flow;
    try {
      await client.invoke(
        new Api.auth.SignIn({
          phoneNumber,
          phoneCodeHash,
          phoneCode,
        })
      );
    } catch (err: any) {
      if ((err?.errorMessage === "SESSION_PASSWORD_NEEDED" || err?.message?.includes("SESSION_PASSWORD_NEEDED") || err?.message?.includes("PASSWORD")) && password) {
        const srp = await (client as any).computeCheckPassword(password);
        await client.invoke(
          new Api.auth.CheckPassword({
            password: srp,
          })
        );
      } else {
        throw err;
      }
    }

    const sessionStr = (client.session as StringSession).save();
    activeSessionString = sessionStr;
    process.env.TELEGRAM_SESSION = sessionStr;
    try {
      fs.writeFileSync(SESSION_FILE_PATH, sessionStr, "utf-8");
    } catch (fsErr) {
      console.error("[Telegram] Erro ao salvar arquivo de sessão:", fsErr);
    }
    sharedClient = client;
    try {
      cachedChannelEntity = await client.getInputEntity(TARGET_CHANNEL_USERNAME);
    } catch (entityErr) {
      console.warn("[Telegram] Não foi possível cachear o canal imediatamente (será resolvido na busca):", entityErr);
    }

    authFlowMap.delete(flowId);
    res.json({ ok: true, session: sessionStr });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || "Código incorreto ou falha ao autenticar." });
  }
}

export async function handleTelegramSaveSession(req: Request, res: Response): Promise<void> {
  const sessionString = typeof req.body?.sessionString === "string" ? req.body.sessionString.trim() : "";
  if (!sessionString || sessionString.length < 10) {
    res.status(400).json({ error: "String de sessão inválida." });
    return;
  }
  try {
    activeSessionString = sessionString;
    process.env.TELEGRAM_SESSION = sessionString;
    fs.writeFileSync(SESSION_FILE_PATH, sessionString, "utf-8");
    sharedClient = null;
    cachedChannelEntity = null;
    res.json({ ok: true });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || "Erro ao salvar sessão." });
  }
}

function parseBookMetadataFromMessage(msg: Api.Message): {
  meta: TelegramBookSearchResult;
  item: ChannelBookItem;
} | null {
  if (!(msg.media instanceof Api.MessageMediaDocument)) return null;
  const doc = msg.media.document;
  if (!(doc instanceof Api.Document)) return null;

  let origFileName = "";
  for (const attr of doc.attributes || []) {
    if (attr instanceof Api.DocumentAttributeFilename && attr.fileName) {
      origFileName = attr.fileName.trim();
      break;
    }
  }

  const mime = (doc.mimeType || "").toLowerCase();
  const lowerName = origFileName.toLowerCase();
  let format: "PDF" | "EPUB" | null = null;
  let ext: "pdf" | "epub" = "pdf";

  if (mime === "application/pdf" || lowerName.endsWith(".pdf")) {
    format = "PDF";
    ext = "pdf";
  } else if (mime === "application/epub+zip" || mime.includes("epub") || lowerName.endsWith(".epub")) {
    format = "EPUB";
    ext = "epub";
  }

  if (!format) return null;

  const sizeBytes = Number(doc.size?.toString() || "0");
  if (sizeBytes > MAX_BOOK_FILE_BYTES) return null;

  const caption = (msg.message || "").trim();
  const lines = caption.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  let title = "";
  let author: string | undefined;

  for (const line of lines) {
    const cleanLine = line.replace(/^[📚📖📕📗📘📙✍️👤🏷️🔹•\-*]+\s*/u, "").trim();
    const titleMatch = /^(?:t[íi]tulo|obra|livro|title)\s*[:\-]\s*(.+)$/i.exec(cleanLine);
    const authorMatch = /^(?:autor(?:a)?|escritor(?:a)?|author|por)\s*[:\-]\s*(.+)$/i.exec(cleanLine);
    if (titleMatch?.[1] && !title) title = titleMatch[1].trim();
    else if (authorMatch?.[1] && !author) author = authorMatch[1].trim();
  }

  const baseFileName = origFileName.replace(/\.(pdf|epub)$/i, "").replace(/_/g, " ").replace(/\s+/g, " ").trim();
  if (!title) {
    const candidateLine = lines.find((l) => !/^https?:\/\//i.test(l) && !/^@/.test(l) && !/^#/.test(l));
    const rawTitleSource = candidateLine ? candidateLine.replace(/^[📚📖📕📗📘📙🔹•\-*]+\s*/u, "").trim() : baseFileName;
    const dashParts = rawTitleSource.split(/\s+[—–-]\s+/);
    if (dashParts.length >= 2 && dashParts[0].length >= 2 && !author) {
      title = dashParts[0].trim();
      author = dashParts.slice(1).join(" - ").trim();
    } else {
      title = rawTitleSource;
    }
  }

  if (!author && baseFileName) {
    const nameDash = baseFileName.split(/\s+[—–-]\s+/);
    if (nameDash.length >= 2 && nameDash[1].trim().length >= 2) {
      if (!title || title === baseFileName) title = nameDash[0].trim();
      author = nameDash.slice(1).join(" - ").trim();
    }
  }

  if (!title) title = `Livro ${msg.id}`;

  const fileName = sanitizeFileName(origFileName || `${title}.${ext}`, ext, msg.id);
  const hasThumb = Array.isArray(doc.thumbs) && doc.thumbs.length > 0;

  messageStore.set(msg.id, msg);

  return {
    meta: {
      id: String(msg.id),
      title: title.slice(0, 140),
      author: author ? author.slice(0, 90) : undefined,
      format,
      sizeBytes,
      sizeLabel: formatFileSize(sizeBytes),
      fileName,
      coverUrl: hasThumb ? `/api/telegram/capa/${msg.id}` : undefined,
    },
    item: {
      id: String(msg.id),
      title,
      author: author || "Domínio Público",
      format,
      messageId: msg.id,
      sizeBytes,
      sizeLabel: formatFileSize(sizeBytes),
      fileName,
      hasThumb,
    },
  };
}

export async function searchTelegramChannelBooks(rawQuery: string): Promise<TelegramBookSearchResult[]> {
  const trimmed = rawQuery.trim().slice(0, 120);
  if (trimmed.length < 2) return [];

  const normQuery = normalizeText(trimmed);
  const cached = searchCache.get(normQuery);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.results;
  }

  const { client, channelEntity } = await getConnectedClient();
  const messages = await client.getMessages(channelEntity, {
    search: trimmed,
    filter: new Api.InputMessagesFilterDocument(),
    limit: 35,
  });

  const collected: TelegramBookSearchResult[] = [];
  for (const msg of messages) {
    if (!msg || typeof msg.id !== "number") continue;
    const parsed = parseBookMetadataFromMessage(msg);
    if (parsed) {
      collected.push(parsed.meta);
    }
  }

  if (searchCache.size >= 60) {
    const oldest = searchCache.keys().next().value;
    if (oldest) searchCache.delete(oldest);
  }
  searchCache.set(normQuery, {
    expiresAt: Date.now() + SEARCH_CACHE_TTL_MS,
    results: collected,
  });

  return collected;
}

export async function getTelegramBookCover(msgId: number): Promise<Buffer | null> {
  const msg = messageStore.get(msgId);
  if (!msg) return null;
  const media = msg.media;
  if (!(media instanceof Api.MessageMediaDocument) || !(media.document instanceof Api.Document)) {
    return null;
  }
  const thumbs = media.document.thumbs || [];
  if (thumbs.length === 0) return null;

  const { client } = await getConnectedClient();
  const targetThumb =
    [...thumbs].reverse().find((t) => !(t instanceof Api.PhotoStrippedSize)) || thumbs[thumbs.length - 1];

  const downloaded = await client.downloadMedia(msg, { thumb: targetThumb });
  if (!downloaded || !Buffer.isBuffer(downloaded)) return null;
  return downloaded;
}

export async function streamTelegramBookFile(
  msgId: number,
  _req: Request,
  res: Response
): Promise<void> {
  let msg = messageStore.get(msgId);
  const { client, channelEntity } = await getConnectedClient();

  if (!msg) {
    const list = await client.getMessages(channelEntity, { ids: [msgId] });
    msg = list?.[0];
    if (msg) messageStore.set(msgId, msg);
  }

  if (!msg || !(msg.media instanceof Api.MessageMediaDocument)) {
    res.status(404).json({ error: "Arquivo do livro não encontrado no canal." });
    return;
  }

  const parsed = parseBookMetadataFromMessage(msg);
  const meta = parsed ? parsed.meta : { fileName: `livro-${msgId}.epub`, sizeBytes: 1500000, format: "EPUB" as const };

  res.setHeader("Content-Type", meta.format === "PDF" ? "application/pdf" : "application/epub+zip");
  if (meta.sizeBytes > 0) {
    res.setHeader("Content-Length", String(meta.sizeBytes));
  }
  res.setHeader("Content-Disposition", `attachment; filename="${meta.fileName}"`);

  const iter = client.iterDownload({
    file: msg.media,
    requestSize: 512 * 1024,
  });

  try {
    for await (const chunk of iter) {
      if (chunk && chunk.length > 0) {
        res.write(chunk);
      }
    }
    res.end();
  } catch (err: any) {
    await iter.close().catch(() => {});
    if (!res.headersSent) {
      res.status(502).json({ error: err?.message || "Erro ao baixar arquivo do Telegram." });
    } else if (!res.writableEnded) {
      res.end();
    }
  }
}
