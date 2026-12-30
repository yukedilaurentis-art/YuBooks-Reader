/**
 * Public catalog fallback stub.
 * Global TELEGRAM_SESSION has been completely removed in favor of per-user
 * encrypted MTProto sessions managed inside server-telegram.ts.
 */

export interface TelegramBookResult {
  id: string;
  messageId: string;
  title: string;
  author: string;
  format: "PDF" | "EPUB";
  preferredExt: "pdf" | "epub";
  sizeBytes?: number;
  sizeLabel?: string;
  downloadUrl?: string;
  coverUrl?: string;
  fileName: string;
  postUrl: string;
}

export function isTelegramConfigured(): boolean {
  return false;
}

export async function searchTelegramChannelBooks(_rawQuery: string, _limit = 30): Promise<TelegramBookResult[]> {
  return [];
}

export async function getTelegramRecentBooks(_limit = 20): Promise<TelegramBookResult[]> {
  return [];
}

export const searchPublicTelegramChannel = searchTelegramChannelBooks;

export async function getTelegramBookCover(_msgId: number): Promise<Buffer | null> {
  return null;
}
