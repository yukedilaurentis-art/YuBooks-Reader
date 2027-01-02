import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import express, { type NextFunction, type Request, type Response } from "express";
import { getApp, getApps, initializeApp } from "firebase-admin/app";
import { getAuth, type DecodedIdToken } from "firebase-admin/auth";
import { Api, TelegramClient } from "telegram";
import { computeCheck } from "telegram/Password.js";
import { StringSession } from "telegram/sessions/index.js";

// ---- Constants ----
const PENDING_TTL_MS = 5 * 60 * 1000;
const CHANNELS_CACHE_TTL_MS = 2 * 60 * 1000;
const MAX_BOOK_FILE_BYTES = 80 * 1024 * 1024;
const VALID_ID_RE = /^[a-zA-Z0-9_\-]{1,128}$/;
const VALID_CHANNEL_ID_RE = /^-?\d{1,20}$/;
const VALID_MSG_ID_RE = /^\d{1,12}$/;

// ---- Firebase Config (projectId & databaseId only — no service account IAM needed) ----
interface FirebaseAppletConfig {
  projectId: string;
  firestoreDatabaseId?: string;
}

function loadFirebaseAppletConfig(): FirebaseAppletConfig {
  const cfgPath = path.resolve(process.cwd(), "firebase-applet-config.json");
  try {
    const raw = fs.readFileSync(cfgPath, "utf8");
    const parsed = JSON.parse(raw) as Partial<FirebaseAppletConfig>;
    return {
      projectId: typeof parsed.projectId === "string" ? parsed.projectId.trim() : "",
      firestoreDatabaseId:
        typeof parsed.firestoreDatabaseId === "string" && parsed.firestoreDatabaseId.trim()
          ? parsed.firestoreDatabaseId.trim()
          : "(default)",
    };
  } catch {
    return {
      projectId: (process.env.FIREBASE_PROJECT_ID || process.env.GCLOUD_PROJECT || "").trim(),
      firestoreDatabaseId: "(default)",
    };
  }
}

const fbConfig = loadFirebaseAppletConfig();
const adminApp = getApps().length
  ? getApp()
  : initializeApp(fbConfig.projectId ? { projectId: fbConfig.projectId } : undefined);
const adminAuth = getAuth(adminApp);

// ---- Secret Parsing & Hygiene ----
function cleanSecretValue(raw: string | undefined): string {
  if (!raw) return "";
  return raw
    .trim()
    .replace(/[\s"'“”‘’`]+/g, "")
    .trim();
}

interface TelegramSecrets {
  apiId: number;
  apiHash: string;
  encryptionKey: Buffer;
}

type SecretCheckResult =
  | { ok: true; secrets: TelegramSecrets }
  | { ok: false; reason: string; configured: boolean };

function decodeEncryptionKey(rawCleaned: string): { key: Buffer } | { error: string } {
  if (!rawCleaned) {
    return { error: "Chave de criptografia do Telegram não definida." };
  }

  // 64 hex characters -> 32 bytes
  if (/^[0-9a-fA-F]{64}$/.test(rawCleaned)) {
    const buf = Buffer.from(rawCleaned, "hex");
    if (buf.length === 32) return { key: buf };
  }

  // Standard or URL-safe base64 (44 chars with auto-padding -> 32 bytes)
  if (/^[A-Za-z0-9+/_=-]+$/.test(rawCleaned)) {
    let b64 = rawCleaned.replace(/-/g, "+").replace(/_/g, "/");
    while (b64.length % 4 !== 0) b64 += "=";
    const buf = Buffer.from(b64, "base64");
    if (buf.length === 32) return { key: buf };
    return {
      error: `Chave de criptografia inválida (${rawCleaned.length} chars / ${buf.length} bytes recebidos; esperado 44 chars / 32 bytes).`,
    };
  }

  const byteLen = Buffer.byteLength(rawCleaned, "utf8");
  return {
    error: `Chave de criptografia inválida (${rawCleaned.length} chars / ${byteLen} bytes recebidos; esperado 44 chars / 32 bytes).`,
  };
}

function readTelegramSecrets(): SecretCheckResult {
  const rawApiId = cleanSecretValue(process.env.TELEGRAM_API_ID);
  const rawApiHash = cleanSecretValue(process.env.TELEGRAM_API_HASH);
  const rawEncKey = cleanSecretValue(process.env.TELEGRAM_SESSION_ENCRYPTION_KEY);

  if (!rawApiId || !rawApiHash || !rawEncKey) {
    return { ok: false, configured: false, reason: "Serviço do Telegram indisponível no momento." };
  }

  const apiId = Number.parseInt(rawApiId, 10);
  if (!Number.isFinite(apiId) || apiId <= 0 || !/^\d+$/.test(rawApiId)) {
    return { ok: false, configured: false, reason: "API ID inválido." };
  }

  if (!/^[0-9a-fA-F]{16,64}$/.test(rawApiHash)) {
    return { ok: false, configured: false, reason: "API Hash inválido." };
  }

  const keyRes = decodeEncryptionKey(rawEncKey);
  if ("error" in keyRes) {
    return { ok: false, configured: false, reason: keyRes.error };
  }

  return {
    ok: true,
    secrets: {
      apiId,
      apiHash: rawApiHash,
      encryptionKey: keyRes.key,
    },
  };
}

// ---- AES-256-GCM Session Encryption ----
function encryptSession(plaintext: string, key: Buffer): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag(); // 16 bytes
  return Buffer.concat([iv, authTag, ciphertext]).toString("base64");
}

function decryptSession(encoded: string, key: Buffer): string {
  const raw = Buffer.from(encoded, "base64");
  if (raw.length <= 28) {
    throw new Error("Encrypted session payload too short.");
  }
  const iv = raw.subarray(0, 12);
  const authTag = raw.subarray(12, 28);
  const ciphertext = raw.subarray(28);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}

// ---- Helpers ----
function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  if (digits.length <= 4) return "****";
  return `***${digits.slice(-4)}`;
}

function normalizePhone(raw: string): string | null {
  const stripped = raw.replace(/[^\d+]/g, "");
  if (!stripped) return null;
  const normalized = stripped.startsWith("+") ? stripped : `+${stripped}`;
  const digitsOnly = normalized.slice(1).replace(/\D/g, "");
  const finalPhone = `+${digitsOnly}`;
  if (finalPhone.length < 9 || finalPhone.length > 20) return null;
  return finalPhone;
}

function createGramJsClient(sessionString: string, apiId: number, apiHash: string): TelegramClient {
  const client = new TelegramClient(new StringSession(sessionString), apiId, apiHash, {
    connectionRetries: 5,
    useWSS: true,
    timeout: 15,
  });
  client.setLogLevel("none" as never);
  return client;
}

function mapTelegramError(err: unknown): { status: number; body: Record<string, unknown> } {
  const e = err as { errorMessage?: string; message?: string; code?: number } | null | undefined;
  const combined = `${e?.errorMessage || ""} ${e?.message || ""}`.toUpperCase();

  if (combined.includes("SESSION_PASSWORD_NEEDED")) {
    return {
      status: 200,
      body: { needsPassword: true, message: "Digite sua senha de duas etapas" },
    };
  }
  if (
    combined.includes("API_ID_INVALID") ||
    combined.includes("API_HASH_INVALID") ||
    combined.includes("API_ID_PUBLISHED_FLOOD")
  ) {
    return { status: 500, body: { error: "API ID ou Hash inválido" } };
  }
  if (combined.includes("PHONE_CODE_INVALID")) {
    return { status: 400, body: { error: "Código inválido" } };
  }
  if (combined.includes("PHONE_CODE_EXPIRED")) {
    return { status: 400, body: { error: "Código vencido" } };
  }
  if (combined.includes("PASSWORD_HASH_INVALID")) {
    return { status: 400, body: { error: "Senha incorreta" } };
  }
  if (combined.includes("PHONE_NUMBER_INVALID")) {
    return { status: 400, body: { error: "Número inválido" } };
  }
  if (combined.includes("PHONE_NUMBER_BANNED")) {
    return { status: 403, body: { error: "Número indisponível no Telegram" } };
  }
  if (combined.includes("PHONE_NUMBER_APP_SIGNUP_FORBIDDEN")) {
    return { status: 400, body: { error: "Crie a conta no app do Telegram antes" } };
  }
  if (combined.includes("FLOOD_WAIT")) {
    return { status: 429, body: { error: "Aguarde um pouco e tente de novo" } };
  }
  if (
    combined.includes("TIMEOUT") ||
    combined.includes("ETIMEDOUT") ||
    combined.includes("ECONNRESET") ||
    combined.includes("ENOTFOUND")
  ) {
    return { status: 504, body: { error: "Tempo esgotado. Tente de novo" } };
  }
  return { status: 502, body: { error: "Falha ao enviar código. Tente de novo" } };
}

function isAuthRevokedError(err: unknown): boolean {
  const e = err as { errorMessage?: string; message?: string } | null | undefined;
  const combined = `${e?.errorMessage || ""} ${e?.message || ""}`.toUpperCase();
  return (
    combined.includes("AUTH_KEY_UNREGISTERED") ||
    combined.includes("SESSION_REVOKED") ||
    combined.includes("SESSION_EXPIRED") ||
    combined.includes("USER_DEACTIVATED")
  );
}

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${Math.round(kb)} KB`;
  return `${(kb / 1024).toFixed(1).replace(".", ",")} MB`;
}

function sanitizeFileName(raw: string, ext: "pdf" | "epub", fallbackId: number): string {
  const cleaned = raw
    .replace(/[/\\?%*:|"<>\r\n]/g, " ")
    .replace(/[\x00-\x1f\x7f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
  if (!cleaned) return `livro-${fallbackId}.${ext}`;
  if (cleaned.toLowerCase().endsWith(`.${ext}`)) return cleaned;
  return `${cleaned.replace(/\.(pdf|epub)$/i, "")}.${ext}`;
}

function parseTitleAndAuthor(rawText: string, fileName: string): { title: string; author: string } {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^https?:\/\//i.test(l) && !/^@/.test(l) && !/^#/.test(l));

  let title = "";
  let author = "";

  for (const line of lines) {
    const clean = line.replace(/^[📚📖📕📗📘📙✍️👤🏷️🔹•\-*]+\s*/u, "").trim();
    const tm = /^(?:t[íi]tulo|obra|livro|title)\s*[:\-]\s*(.+)$/i.exec(clean);
    const am = /^(?:autor(?:a)?|escritor(?:a)?|author|por)\s*[:\-]\s*(.+)$/i.exec(clean);
    if (tm?.[1] && !title) title = tm[1].trim();
    else if (am?.[1] && !author) author = am[1].trim();
  }

  const baseFile = fileName
    .replace(/\.(pdf|epub)$/i, "")
    .replace(/[_]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!title) {
    const candidate = lines[0]?.replace(/^[📚📖📕📗📘📙🔹•\-*]+\s*/u, "").trim() || baseFile;
    const parts = candidate.split(/\s+[—–-]\s+/);
    if (parts.length >= 2 && parts[0].length >= 2 && !author) {
      title = parts[0].trim();
      author = parts.slice(1).join(" - ").trim();
    } else {
      title = candidate;
    }
  }

  if (!author && baseFile) {
    const parts = baseFile.split(/\s+[—–-]\s+/);
    if (parts.length >= 2 && parts[1].trim().length >= 2) {
      if (!title || title === baseFile) title = parts[0].trim();
      author = parts.slice(1).join(" - ").trim();
    }
  }

  return {
    title: (title || baseFile || "Sem título").slice(0, 140),
    author: (author || "").slice(0, 90),
  };
}

// ---- Firestore REST API (user's own verified ID Token, zero IAM needed) ----
function getFirestoreDocPath(uid: string): string {
  const dbId = fbConfig.firestoreDatabaseId || "(default)";
  return `projects/${fbConfig.projectId}/databases/${encodeURIComponent(dbId)}/documents/users/${encodeURIComponent(uid)}/private/telegram`;
}

function getFirestoreDocUrl(uid: string): string {
  return `https://firestore.googleapis.com/v1/${getFirestoreDocPath(uid)}`;
}

function getFirestoreCommitUrl(): string {
  const dbId = fbConfig.firestoreDatabaseId || "(default)";
  return `https://firestore.googleapis.com/v1/projects/${fbConfig.projectId}/databases/${encodeURIComponent(dbId)}/documents:commit`;
}

interface StoredTelegramDoc {
  encryptedSession: string;
  connectedAt: string | null;
}

async function readTelegramDoc(uid: string, idToken: string): Promise<StoredTelegramDoc | null> {
  const res = await fetch(getFirestoreDocUrl(uid), {
    method: "GET",
    headers: { Authorization: `Bearer ${idToken}` },
  });
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new Error(`Firestore read failed (${res.status})`);
  }
  const data = (await res.json()) as {
    fields?: {
      encryptedSession?: { stringValue?: string };
      connectedAt?: { timestampValue?: string };
    };
  };
  const encryptedSession = data?.fields?.encryptedSession?.stringValue;
  if (!encryptedSession || typeof encryptedSession !== "string") return null;
  return {
    encryptedSession,
    connectedAt: data?.fields?.connectedAt?.timestampValue || null,
  };
}

async function writeTelegramDoc(uid: string, idToken: string, encryptedSession: string): Promise<string | null> {
  const dbId = fbConfig.firestoreDatabaseId || "(default)";
  const docName = `projects/${fbConfig.projectId}/databases/${dbId}/documents/users/${uid}/private/telegram`;
  const res = await fetch(getFirestoreCommitUrl(), {
    method: "POST",
    headers: {
      Authorization: `Bearer ${idToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      writes: [
        {
          update: {
            name: docName,
            fields: {
              encryptedSession: { stringValue: encryptedSession },
            },
          },
          updateTransforms: [
            {
              fieldPath: "connectedAt",
              setToServerValue: "REQUEST_TIME",
            },
          ],
        },
      ],
    }),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    console.warn("[telegram] Firestore commit failed:", res.status, errText.slice(0, 180));
    throw new Error(`Firestore write failed (${res.status})`);
  }
  try {
    const body = (await res.json()) as { commitTime?: string };
    return body?.commitTime || new Date().toISOString();
  } catch {
    return new Date().toISOString();
  }
}

async function deleteTelegramDoc(uid: string, idToken: string): Promise<void> {
  const res = await fetch(getFirestoreDocUrl(uid), {
    method: "DELETE",
    headers: { Authorization: `Bearer ${idToken}` },
  });
  if (res.status === 404 || res.ok) return;
  throw new Error(`Firestore delete failed (${res.status})`);
}

// ---- In-Memory Pending Logins & Channel Cache ----
interface PendingLogin {
  client: TelegramClient;
  phone: string;
  phoneCodeHash: string;
  expiresAt: number;
}

export interface UserTelegramChannel {
  id: string;
  title: string;
  username: string | null;
  hasPhoto: boolean;
}

function isNossaBibliotecaChannel(ch: { title?: string; username?: string | null }): boolean {
  const u = (ch.username || "").toLowerCase();
  const t = (ch.title || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  return u.includes("nossabiblioteca") || t.includes("nossa biblioteca");
}

function sortChannelsPrioritizingNossaBiblioteca(list: UserTelegramChannel[]): UserTelegramChannel[] {
  return [...list].sort((a, b) => {
    const aNb = isNossaBibliotecaChannel(a) ? 1 : 0;
    const bNb = isNossaBibliotecaChannel(b) ? 1 : 0;
    if (aNb !== bNb) return bNb - aNb;
    return a.title.localeCompare(b.title, "pt-BR");
  });
}

const pendingLogins = new Map<string, PendingLogin>();
const channelsCache = new Map<string, { expiresAt: number; channels: UserTelegramChannel[] }>();
const photoCache = new Map<string, { expiresAt: number; buffer: Buffer }>();

async function safeDisconnect(client: TelegramClient | null | undefined): Promise<void> {
  if (!client) return;
  try {
    await client.disconnect();
  } catch {
    // Ignore disconnect errors
  }
}

async function clearPendingLogin(uid: string): Promise<void> {
  const pending = pendingLogins.get(uid);
  if (!pending) return;
  pendingLogins.delete(uid);
  await safeDisconnect(pending.client);
}

// Periodic cleanup of expired pending logins & stale caches
setInterval(() => {
  const now = Date.now();
  for (const [uid, entry] of pendingLogins.entries()) {
    if (entry.expiresAt <= now) {
      pendingLogins.delete(uid);
      void safeDisconnect(entry.client);
    }
  }
  for (const [uid, entry] of channelsCache.entries()) {
    if (entry.expiresAt <= now) channelsCache.delete(uid);
  }
  for (const [k, entry] of photoCache.entries()) {
    if (entry.expiresAt <= now) photoCache.delete(k);
  }
}, 60_000).unref();

// ---- Express Auth Middleware ----
interface AuthedRequest extends Request {
  fbUser?: DecodedIdToken;
  fbIdToken?: string;
}

async function requireFirebaseAuth(req: AuthedRequest, res: Response, next: NextFunction): Promise<void> {
  const authHeader = req.headers.authorization || "";
  if (!authHeader.startsWith("Bearer ")) {
    res.status(401).json({ error: "Faça login na sua conta para continuar." });
    return;
  }
  const token = authHeader.slice(7).trim();
  if (!token) {
    res.status(401).json({ error: "Token de autenticação ausente." });
    return;
  }
  try {
    const decoded = await adminAuth.verifyIdToken(token);
    if (!decoded?.uid || !VALID_ID_RE.test(decoded.uid)) {
      res.status(401).json({ error: "Sessão inválida." });
      return;
    }
    if (decoded.email_verified !== true) {
      res.status(403).json({ error: "Confirme seu e-mail para usar esta função." });
      return;
    }
    req.fbUser = decoded;
    req.fbIdToken = token;
    next();
  } catch {
    res.status(401).json({ error: "Sessão expirada. Entre novamente na sua conta." });
  }
}

async function withUserTelegramClient<T>(
  uid: string,
  idToken: string,
  fn: (client: TelegramClient) => Promise<T>
): Promise<{ ok: true; data: T } | { ok: false; status: number; error: string }> {
  const secretCheck = readTelegramSecrets();
  if (!secretCheck.ok) {
    const reason = "reason" in secretCheck ? secretCheck.reason : "Configuração do servidor indisponível.";
    return { ok: false, status: 503, error: reason };
  }

  let doc: StoredTelegramDoc | null = null;
  try {
    doc = await readTelegramDoc(uid, idToken);
  } catch {
    return { ok: false, status: 502, error: "Não foi possível verificar sua conexão do Telegram." };
  }

  if (!doc) {
    return { ok: false, status: 404, error: "Telegram não conectado." };
  }

  let sessionString: string;
  try {
    sessionString = decryptSession(doc.encryptedSession, secretCheck.secrets.encryptionKey);
  } catch {
    return { ok: false, status: 500, error: "Não foi possível ler sua sessão salva. Reconecte o Telegram." };
  }

  const client = createGramJsClient(sessionString, secretCheck.secrets.apiId, secretCheck.secrets.apiHash);
  try {
    await client.connect();
    const result = await fn(client);
    return { ok: true, data: result };
  } catch (err) {
    if (isAuthRevokedError(err)) {
      channelsCache.delete(uid);
      return { ok: false, status: 401, error: "Sessão do Telegram encerrada no próprio Telegram. Reconecte ou desconecte manualmente." };
    }
    const mapped = mapTelegramError(err);
    const errMsg = typeof mapped.body.error === "string" ? mapped.body.error : "Erro ao acessar o Telegram.";
    return { ok: false, status: mapped.status, error: errMsg };
  } finally {
    await safeDisconnect(client);
  }
}

// ---- Router ----
export function createTelegramRouter(): express.Router {
  const router = express.Router();
  router.use(requireFirebaseAuth);

  // 1. GET /api/telegram/status
  router.get("/status", async (req: AuthedRequest, res: Response) => {
    const uid = req.fbUser!.uid;
    const idToken = req.fbIdToken!;
    const secretCheck = readTelegramSecrets();
    try {
      const doc = await readTelegramDoc(uid, idToken).catch(() => null);
      res.json({
        configured: secretCheck.ok,
        connected: Boolean(doc),
        connectedAt: doc?.connectedAt || null,
      });
    } catch {
      res.status(502).json({
        configured: secretCheck.ok,
        connected: false,
        connectedAt: null,
        error: "Não foi possível verificar sua conexão do Telegram.",
      });
    }
  });

  // 2. POST /api/telegram/send-code
  router.post("/send-code", async (req: AuthedRequest, res: Response) => {
    const uid = req.fbUser!.uid;
    const secretCheck = readTelegramSecrets();
    if (!secretCheck.ok) {
      const reason = "reason" in secretCheck ? secretCheck.reason : "Configuração do servidor indisponível.";
      res.status(503).json({ error: reason });
      return;
    }

    const rawPhone = typeof req.body?.phone === "string" ? req.body.phone : "";
    const phone = normalizePhone(rawPhone);
    if (!phone) {
      res.status(400).json({ error: "Número inválido" });
      return;
    }

    await clearPendingLogin(uid);

    const client = createGramJsClient("", secretCheck.secrets.apiId, secretCheck.secrets.apiHash);
    try {
      await client.connect();
      const sendRes = await client.sendCode(
        { apiId: secretCheck.secrets.apiId, apiHash: secretCheck.secrets.apiHash },
        phone
      );
      if (!sendRes?.phoneCodeHash) {
        await safeDisconnect(client);
        res.status(502).json({ error: "Falha ao enviar código. Tente de novo" });
        return;
      }

      pendingLogins.set(uid, {
        client,
        phone,
        phoneCodeHash: sendRes.phoneCodeHash,
        expiresAt: Date.now() + PENDING_TTL_MS,
      });

      console.info(`[telegram] Verification code requested for ${maskPhone(phone)}`);
      res.json({ ok: true });
    } catch (err) {
      await safeDisconnect(client);
      const mapped = mapTelegramError(err);
      res.status(mapped.status).json(mapped.body);
    }
  });

  // 3. POST /api/telegram/sign-in
  router.post("/sign-in", async (req: AuthedRequest, res: Response) => {
    const uid = req.fbUser!.uid;
    const idToken = req.fbIdToken!;
    const secretCheck = readTelegramSecrets();
    if (!secretCheck.ok) {
      const reason = "reason" in secretCheck ? secretCheck.reason : "Configuração do servidor indisponível.";
      res.status(503).json({ error: reason });
      return;
    }

    const pending = pendingLogins.get(uid);
    if (!pending || pending.expiresAt <= Date.now()) {
      await clearPendingLogin(uid);
      res.status(400).json({ error: "Código vencido" });
      return;
    }

    const rawCode = typeof req.body?.code === "string" ? req.body.code.replace(/\D/g, "").trim() : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";

    if (!password && !rawCode) {
      res.status(400).json({ error: "Informe o código recebido no Telegram." });
      return;
    }

    try {
      if (password) {
        const passwordInfo = await pending.client.invoke(new Api.account.GetPassword());
        const checked = await computeCheck(passwordInfo, password);
        await pending.client.invoke(new Api.auth.CheckPassword({ password: checked }));
      } else {
        await pending.client.invoke(
          new Api.auth.SignIn({
            phoneNumber: pending.phone,
            phoneCodeHash: pending.phoneCodeHash,
            phoneCode: rawCode,
          })
        );
      }

      const rawSession = pending.client.session.save() as unknown as string;
      if (!rawSession || typeof rawSession !== "string" || rawSession.length < 10) {
        await clearPendingLogin(uid);
        res.status(502).json({ error: "Não foi possível salvar a sessão do Telegram." });
        return;
      }

      const encryptedSession = encryptSession(rawSession, secretCheck.secrets.encryptionKey);
      const connectedAt = await writeTelegramDoc(uid, idToken, encryptedSession);

      channelsCache.delete(uid);
      await clearPendingLogin(uid);

      res.json({ ok: true, connected: true, connectedAt });
    } catch (err) {
      const mapped = mapTelegramError(err);
      if (mapped.body.needsPassword === true) {
        // Keep pending login alive while user enters 2FA password
        pending.expiresAt = Date.now() + PENDING_TTL_MS;
      }
      res.status(mapped.status).json(mapped.body);
    }
  });

  // 4. POST /api/telegram/disconnect
  router.post("/disconnect", async (req: AuthedRequest, res: Response) => {
    const uid = req.fbUser!.uid;
    const idToken = req.fbIdToken!;

    await clearPendingLogin(uid);
    channelsCache.delete(uid);
    for (const key of photoCache.keys()) {
      if (key.startsWith(`${uid}:`)) photoCache.delete(key);
    }

    const secretCheck = readTelegramSecrets();
    try {
      const doc = await readTelegramDoc(uid, idToken).catch(() => null);
      if (doc && secretCheck.ok) {
        try {
          const sessionString = decryptSession(doc.encryptedSession, secretCheck.secrets.encryptionKey);
          const client = createGramJsClient(sessionString, secretCheck.secrets.apiId, secretCheck.secrets.apiHash);
          try {
            await client.connect();
            await client.invoke(new Api.auth.LogOut());
          } catch {
            // Ignore logout errors if session was already revoked
          } finally {
            await safeDisconnect(client);
          }
        } catch {
          // Ignore decryption failure on disconnect so we still delete the doc
        }
      }
      await deleteTelegramDoc(uid, idToken);
      res.json({ ok: true, connected: false });
    } catch {
      res.status(502).json({ error: "Não foi possível desconectar agora. Tente novamente." });
    }
  });

  // 5. GET /api/telegram/channels
  router.get("/channels", async (req: AuthedRequest, res: Response) => {
    const uid = req.fbUser!.uid;
    const idToken = req.fbIdToken!;

    const cached = channelsCache.get(uid);
    if (cached && cached.expiresAt > Date.now()) {
      res.json({ channels: cached.channels });
      return;
    }

    const outcome = await withUserTelegramClient(uid, idToken, async (client) => {
      const dialogs = await client.getDialogs({ limit: 80 });
      const list: UserTelegramChannel[] = [];
      for (const dialog of dialogs) {
        if (!dialog.isChannel && !dialog.isGroup) continue;
        const entity = dialog.entity;
        if (!entity) continue;
        const id = dialog.id?.toString() || "";
        if (!VALID_CHANNEL_ID_RE.test(id)) continue;
        const title = (dialog.title || "").trim();
        if (!title) continue;
        const username =
          "username" in entity && typeof entity.username === "string" && entity.username.trim()
            ? entity.username.trim()
            : null;
        const hasPhoto =
          "photo" in entity && Boolean(entity.photo) && !(entity.photo instanceof Api.ChatPhotoEmpty);
        list.push({ id, title: title.slice(0, 120), username, hasPhoto });
      }
      return sortChannelsPrioritizingNossaBiblioteca(list);
    });

    if (!outcome.ok) {
      const fail = outcome as { ok: false; status: number; error: string };
      res.status(fail.status).json({ error: fail.error, channels: [] });
      return;
    }

    channelsCache.set(uid, {
      expiresAt: Date.now() + CHANNELS_CACHE_TTL_MS,
      channels: outcome.data,
    });
    res.json({ channels: outcome.data });
  });

  // 6. GET /api/telegram/channel-photo/:channelId
  router.get("/channel-photo/:channelId", async (req: AuthedRequest, res: Response) => {
    const uid = req.fbUser!.uid;
    const idToken = req.fbIdToken!;
    const channelId = typeof req.params.channelId === "string" ? req.params.channelId.trim() : "";
    if (!VALID_CHANNEL_ID_RE.test(channelId)) {
      res.status(400).end();
      return;
    }

    const cacheKey = `${uid}:${channelId}`;
    const cached = photoCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      res.setHeader("Content-Type", "image/jpeg");
      res.setHeader("Cache-Control", "private, max-age=3600");
      res.send(cached.buffer);
      return;
    }

    const outcome = await withUserTelegramClient(uid, idToken, async (client) => {
      const entity = await client.getEntity(channelId);
      const buf = await client.downloadProfilePhoto(entity, { isBig: false });
      if (!buf || !Buffer.isBuffer(buf) || buf.length === 0) return null;
      return buf;
    });

    if (!outcome.ok || !outcome.data) {
      res.status(404).end();
      return;
    }

    if (photoCache.size >= 200) {
      const oldest = photoCache.keys().next().value;
      if (oldest) photoCache.delete(oldest);
    }
    photoCache.set(cacheKey, { expiresAt: Date.now() + 60 * 60 * 1000, buffer: outcome.data });

    res.setHeader("Content-Type", "image/jpeg");
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.send(outcome.data);
  });

  // 7. GET /api/telegram/search
  router.get("/search", async (req: AuthedRequest, res: Response) => {
    const uid = req.fbUser!.uid;
    const idToken = req.fbIdToken!;
    const rawQuery = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 120) : "";
    const channelFilter = typeof req.query.channelId === "string" ? req.query.channelId.trim() : "";

    if (rawQuery.length < 2 && !channelFilter) {
      res.json({ results: [] });
      return;
    }
    if (channelFilter && !VALID_CHANNEL_ID_RE.test(channelFilter)) {
      res.status(400).json({ error: "Canal inválido.", results: [] });
      return;
    }

    const outcome = await withUserTelegramClient(uid, idToken, async (client) => {
      let targetChannels: UserTelegramChannel[] = [];
      const cached = channelsCache.get(uid);
      if (cached && cached.expiresAt > Date.now()) {
        targetChannels = cached.channels;
      } else {
        const dialogs = await client.getDialogs({ limit: 80 });
        for (const dialog of dialogs) {
          if (!dialog.isChannel && !dialog.isGroup) continue;
          const entity = dialog.entity;
          if (!entity) continue;
          const id = dialog.id?.toString() || "";
          if (!VALID_CHANNEL_ID_RE.test(id)) continue;
          const title = (dialog.title || "").trim();
          if (!title) continue;
          const username =
            "username" in entity && typeof entity.username === "string" && entity.username.trim()
              ? entity.username.trim()
              : null;
          const hasPhoto =
            "photo" in entity && Boolean(entity.photo) && !(entity.photo instanceof Api.ChatPhotoEmpty);
          targetChannels.push({ id, title: title.slice(0, 120), username, hasPhoto });
        }
        targetChannels = sortChannelsPrioritizingNossaBiblioteca(targetChannels);
        channelsCache.set(uid, {
          expiresAt: Date.now() + CHANNELS_CACHE_TTL_MS,
          channels: targetChannels,
        });
      }

      const orderedChannels = sortChannelsPrioritizingNossaBiblioteca(targetChannels);
      const selected = channelFilter
        ? orderedChannels.filter((c) => c.id === channelFilter)
        : [
            ...orderedChannels.filter((c) => isNossaBibliotecaChannel(c)),
            ...orderedChannels.filter((c) => !isNossaBibliotecaChannel(c)).slice(0, 7),
          ];

      const results: Array<{
        id: string;
        channelId: string;
        channelTitle: string;
        messageId: string;
        title: string;
        author: string;
        source: string;
        format: "PDF" | "EPUB";
        preferredExt: "pdf" | "epub";
        sizeBytes?: number;
        sizeLabel?: string;
        downloadUrl: string;
        coverUrl?: string;
        language: "PT";
        isTelegramPriority: boolean;
      }> = [];

      await Promise.all(
        selected.map(async (ch) => {
          try {
            const perChannelLimit = channelFilter ? 30 : isNossaBibliotecaChannel(ch) ? 25 : 10;
            const messages = await client.getMessages(ch.id, {
              search: rawQuery || undefined,
              filter: new Api.InputMessagesFilterDocument(),
              limit: perChannelLimit,
            });
            for (const msg of messages) {
              if (!msg || typeof msg.id !== "number") continue;
              if (!(msg.media instanceof Api.MessageMediaDocument)) continue;
              const doc = msg.media.document;
              if (!(doc instanceof Api.Document)) continue;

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
              if (mime === "application/epub+zip" || mime.includes("epub") || lowerName.endsWith(".epub")) {
                format = "EPUB";
                ext = "epub";
              } else if (mime === "application/pdf" || lowerName.endsWith(".pdf")) {
                format = "PDF";
                ext = "pdf";
              }
              if (!format) continue;

              const sizeBytes = Number(doc.size?.toString() || "0");
              if (sizeBytes > MAX_BOOK_FILE_BYTES) continue;

              const { title, author } = parseTitleAndAuthor(msg.message || "", origFileName);
              const hasThumb = Array.isArray(doc.thumbs) && doc.thumbs.length > 0;
              results.push({
                id: `tg-${ch.id}-${msg.id}`,
                channelId: ch.id,
                channelTitle: ch.title,
                messageId: String(msg.id),
                title,
                author,
                source: ch.title,
                format,
                preferredExt: ext,
                sizeBytes: sizeBytes > 0 ? sizeBytes : undefined,
                sizeLabel: sizeBytes > 0 ? formatFileSize(sizeBytes) : undefined,
                downloadUrl: `/api/telegram/file/${encodeURIComponent(ch.id)}/${msg.id}`,
                coverUrl: hasThumb ? `/api/telegram/cover/${encodeURIComponent(ch.id)}/${msg.id}` : undefined,
                language: "PT",
                isTelegramPriority: true,
              });
            }
          } catch {
            // Skip unreachable channel without failing the whole search
          }
        })
      );

      results.sort((a, b) => {
        const aNb = isNossaBibliotecaChannel({ title: a.channelTitle }) ? 1 : 0;
        const bNb = isNossaBibliotecaChannel({ title: b.channelTitle }) ? 1 : 0;
        return bNb - aNb;
      });
      return results;
    });

    if (!outcome.ok) {
      const fail = outcome as { ok: false; status: number; error: string };
      res.status(fail.status).json({ error: fail.error, results: [] });
      return;
    }

    res.json({ results: outcome.data });
  });

  // Optional authenticated book thumbnail endpoint for user channels
  router.get("/cover/:channelId/:messageId", async (req: AuthedRequest, res: Response) => {
    const uid = req.fbUser!.uid;
    const idToken = req.fbIdToken!;
    const channelId = typeof req.params.channelId === "string" ? req.params.channelId.trim() : "";
    const msgIdStr = typeof req.params.messageId === "string" ? req.params.messageId.trim() : "";
    if (!VALID_CHANNEL_ID_RE.test(channelId) || !VALID_MSG_ID_RE.test(msgIdStr)) {
      res.status(400).end();
      return;
    }

    const cacheKey = `${uid}:cov:${channelId}:${msgIdStr}`;
    const cached = photoCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      res.setHeader("Content-Type", "image/jpeg");
      res.setHeader("Cache-Control", "private, max-age=3600");
      res.send(cached.buffer);
      return;
    }

    const outcome = await withUserTelegramClient(uid, idToken, async (client) => {
      const list = await client.getMessages(channelId, { ids: [Number(msgIdStr)] });
      const msg = list?.[0];
      if (!msg || !(msg.media instanceof Api.MessageMediaDocument) || !(msg.media.document instanceof Api.Document)) {
        return null;
      }
      const thumbs = msg.media.document.thumbs || [];
      if (thumbs.length === 0) return null;
      const targetThumb =
        [...thumbs].reverse().find((t) => !(t instanceof Api.PhotoStrippedSize)) || thumbs[thumbs.length - 1];
      const buf = await client.downloadMedia(msg, { thumb: targetThumb });
      if (!buf || !Buffer.isBuffer(buf)) return null;
      return buf;
    });

    if (!outcome.ok || !outcome.data) {
      res.status(404).end();
      return;
    }

    if (photoCache.size >= 250) {
      const oldest = photoCache.keys().next().value;
      if (oldest) photoCache.delete(oldest);
    }
    photoCache.set(cacheKey, { expiresAt: Date.now() + 60 * 60 * 1000, buffer: outcome.data });

    res.setHeader("Content-Type", "image/jpeg");
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.send(outcome.data);
  });

  // 8. GET /api/telegram/file/:channelId/:messageId
  router.get("/file/:channelId/:messageId", async (req: AuthedRequest, res: Response) => {
    const uid = req.fbUser!.uid;
    const idToken = req.fbIdToken!;
    const channelId = typeof req.params.channelId === "string" ? req.params.channelId.trim() : "";
    const msgIdStr = typeof req.params.messageId === "string" ? req.params.messageId.trim() : "";
    if (!VALID_CHANNEL_ID_RE.test(channelId) || !VALID_MSG_ID_RE.test(msgIdStr)) {
      res.status(400).json({ error: "Identificador inválido." });
      return;
    }
    const msgId = Number(msgIdStr);

    const secretCheck = readTelegramSecrets();
    if (!secretCheck.ok) {
      const reason = "reason" in secretCheck ? secretCheck.reason : "Configuração do servidor indisponível.";
      res.status(503).json({ error: reason });
      return;
    }

    let doc: StoredTelegramDoc | null = null;
    try {
      doc = await readTelegramDoc(uid, idToken);
    } catch {
      res.status(502).json({ error: "Não foi possível verificar sua conexão do Telegram." });
      return;
    }
    if (!doc) {
      res.status(404).json({ error: "Telegram não conectado." });
      return;
    }

    let sessionString: string;
    try {
      sessionString = decryptSession(doc.encryptedSession, secretCheck.secrets.encryptionKey);
    } catch {
      res.status(500).json({ error: "Não foi possível ler sua sessão salva. Reconecte o Telegram." });
      return;
    }

    const client = createGramJsClient(sessionString, secretCheck.secrets.apiId, secretCheck.secrets.apiHash);
    try {
      await client.connect();
      const list = await client.getMessages(channelId, { ids: [msgId] });
      const msg = list?.[0];
      if (!msg || !(msg.media instanceof Api.MessageMediaDocument) || !(msg.media.document instanceof Api.Document)) {
        res.status(404).json({ error: "Arquivo não encontrado." });
        return;
      }

      const document = msg.media.document;
      let origFileName = "";
      for (const attr of document.attributes || []) {
        if (attr instanceof Api.DocumentAttributeFilename && attr.fileName) {
          origFileName = attr.fileName.trim();
          break;
        }
      }
      const mime = (document.mimeType || "").toLowerCase();
      const ext: "pdf" | "epub" =
        mime === "application/pdf" || origFileName.toLowerCase().endsWith(".pdf") ? "pdf" : "epub";
      const fileName = sanitizeFileName(origFileName || `livro-${msgId}.${ext}`, ext, msgId);
      const sizeBytes = Number(document.size?.toString() || "0");
      if (sizeBytes > MAX_BOOK_FILE_BYTES) {
        res.status(413).json({ error: "Arquivo grande demais para importação." });
        return;
      }

      res.setHeader("Content-Type", ext === "pdf" ? "application/pdf" : "application/epub+zip");
      if (sizeBytes > 0) {
        res.setHeader("Content-Length", String(sizeBytes));
      }
      res.setHeader("Content-Disposition", `attachment; filename="${fileName}"`);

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
      } catch {
        await iter.close().catch(() => {});
        if (!res.headersSent) {
          res.status(502).json({ error: "Erro ao baixar o arquivo." });
        } else if (!res.writableEnded) {
          res.end();
        }
      }
    } catch (err) {
      if (isAuthRevokedError(err)) {
        channelsCache.delete(uid);
        if (!res.headersSent) {
          res.status(401).json({ error: "Sessão do Telegram encerrada no próprio Telegram. Reconecte ou desconecte manualmente." });
        }
      } else if (!res.headersSent) {
        const mapped = mapTelegramError(err);
        res.status(mapped.status).json(mapped.body);
      }
    } finally {
      await safeDisconnect(client);
    }
  });

  return router;
}
