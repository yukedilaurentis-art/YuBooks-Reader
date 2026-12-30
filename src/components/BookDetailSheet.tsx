import React, { useEffect, useState } from 'react';
import { BookOpen, BookPlus, Check, Download, Loader2, RotateCcw, X } from 'lucide-react';
import { Book } from '../types';
import { parseBookFile } from '../utils/bookParser';
import { getApiUrl } from '../utils/ttsUtils';
import { telegramAuthedFetch } from '../utils/telegramClient';
import DiscoverCover, { DiscoverBookItem } from './DiscoverCover';

interface BookDetailSheetProps {
  book: DiscoverBookItem;
  accentColor: string;
  libraryBooks: Book[];
  onClose: () => void;
  onImportBook: (book: Book) => void;
  onOpenBook: (book: Book) => void;
}

function normalizeMatch(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export default function BookDetailSheet({
  book,
  accentColor,
  libraryBooks,
  onClose,
  onImportBook,
  onOpenBook,
}: BookDetailSheetProps) {
  const [detail, setDetail] = useState<DiscoverBookItem>(book);
  const [loadingDetail, setLoadingDetail] = useState(false);

  const [actionMode, setActionMode] = useState<'idle' | 'downloading' | 'importing'>('idle');
  const [progress, setProgress] = useState(0);
  const [statusLabel, setStatusLabel] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [downloadedOk, setDownloadedOk] = useState(false);
  const [importedBook, setImportedBook] = useState<Book | null>(null);

  const existingInLibrary = libraryBooks.find((b) => {
    if (b.sourceId && b.sourceId === detail.id) return true;
    const nt = normalizeMatch(b.title);
    const dt = normalizeMatch(detail.title);
    if (!nt || !dt) return false;
    return nt === dt;
  });

  useEffect(() => {
    setDetail(book);
    setErrorMsg(null);
    setDownloadedOk(false);
    setImportedBook(null);
    setProgress(0);
    setStatusLabel('');

    if (!book.resolveUrl) return;
    if (book.synopsis && (book.downloadUrl || book.epubUrl || book.pdfUrl)) return;

    let cancelled = false;
    setLoadingDetail(true);
    fetch(
      getApiUrl(
        `/api/discover/detail?source=${encodeURIComponent(book.source)}&resolveUrl=${encodeURIComponent(
          book.resolveUrl
        )}`
      )
    )
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (cancelled || !data || typeof data !== 'object') return;
        setDetail((prev) => ({
          ...prev,
          author: prev.author || data.author || '',
          synopsis: prev.synopsis || data.synopsis || undefined,
          coverUrl: prev.coverUrl || data.coverUrl || undefined,
          downloadUrl: prev.downloadUrl || data.downloadUrl || undefined,
          epubUrl: prev.epubUrl || data.epubUrl || undefined,
          pdfUrl: prev.pdfUrl || data.pdfUrl || undefined,
          format: data.format || prev.format,
          preferredExt: data.preferredExt || prev.preferredExt,
          sizeLabel: prev.sizeLabel || data.sizeLabel || undefined,
        }));
      })
      .catch(() => {
        // Keep base metadata silently
      })
      .finally(() => {
        if (!cancelled) setLoadingDetail(false);
      });

    return () => {
      cancelled = true;
    };
  }, [book]);

  const buildDownloadEndpoint = () => {
    const preferredUrl = detail.epubUrl || detail.downloadUrl || detail.pdfUrl || '';
    if (preferredUrl.startsWith('/api/')) {
      return getApiUrl(preferredUrl);
    }
    const preferExt = detail.epubUrl ? 'epub' : detail.preferredExt || 'epub';
    const params = new URLSearchParams({
      source: detail.source,
      prefer: preferExt,
      filename: `${detail.title}.${preferExt}`,
    });
    if (preferredUrl) params.set('url', preferredUrl);
    if (detail.resolveUrl) params.set('resolveUrl', detail.resolveUrl);
    return getApiUrl(`/api/discover/download?${params.toString()}`);
  };

  const fetchBookBlobWithProgress = async (): Promise<{ blob: Blob; ext: 'epub' | 'pdf'; filename: string }> => {
    const endpoint = buildDownloadEndpoint();
    const isAuthedTelegram = endpoint.includes('/api/telegram/file/');
    const response = isAuthedTelegram ? await telegramAuthedFetch(endpoint) : await fetch(endpoint);
    if (!response.ok) {
      let msg = 'Não foi possível baixar este livro.';
      try {
        const j = await response.json();
        if (typeof j?.error === 'string' && j.error.trim()) msg = j.error;
      } catch {
        // ignore JSON parse error
      }
      throw new Error(msg);
    }

    const contentType = (response.headers.get('content-type') || '').toLowerCase();
    const disp = response.headers.get('content-disposition') || '';
    const extMatch = /filename="[^"]*\.(epub|pdf)"/i.exec(disp);
    const ext: 'epub' | 'pdf' =
      extMatch?.[1]?.toLowerCase() === 'pdf' || contentType.includes('pdf')
        ? 'pdf'
        : 'epub';
    const safeName = `${detail.title.replace(/[/\\?%*:|"<>]/g, ' ').trim().slice(0, 90) || 'livro'}.${ext}`;

    const totalBytes = Number(response.headers.get('content-length') || '0');
    if (!response.body) {
      const blob = await response.blob();
      setProgress(100);
      return { blob, ext, filename: safeName };
    }

    const reader = response.body.getReader();
    const chunks: BlobPart[] = [];
    let received = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        received += value.byteLength;
        if (totalBytes > 0) {
          setProgress(Math.min(95, Math.round((received / totalBytes) * 95)));
        } else {
          setProgress((prev) => Math.min(90, prev + 8));
        }
      }
    }

    const blob = new Blob(chunks, {
      type: ext === 'pdf' ? 'application/pdf' : 'application/epub+zip',
    });
    if (blob.size < 128) {
      throw new Error('Arquivo incompleto.');
    }
    return { blob, ext, filename: safeName };
  };

  const handleDownload = async () => {
    if (actionMode !== 'idle') return;
    setActionMode('downloading');
    setErrorMsg(null);
    setDownloadedOk(false);
    setProgress(8);
    setStatusLabel('Baixando...');

    try {
      const { blob, filename } = await fetchBookBlobWithProgress();
      setProgress(100);
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 10000);
      setDownloadedOk(true);
      setStatusLabel('');
    } catch (err: any) {
      setErrorMsg(err?.message || 'Erro ao baixar.');
    } finally {
      setActionMode('idle');
    }
  };

  const handleImport = async () => {
    if (actionMode !== 'idle') return;
    if (existingInLibrary) {
      onOpenBook(existingInLibrary);
      onClose();
      return;
    }

    setActionMode('importing');
    setErrorMsg(null);
    setProgress(6);
    setStatusLabel('Baixando...');

    try {
      const { blob, ext, filename } = await fetchBookBlobWithProgress();
      setStatusLabel('Preparando leitura...');
      setProgress(92);

      const file = new File([blob], filename, {
        type: ext === 'pdf' ? 'application/pdf' : 'application/epub+zip',
      });
      const parsed = await parseBookFile(file, (msg) => {
        if (msg) setStatusLabel(msg);
      });

      const finalBook: Book = {
        ...parsed,
        id: detail.id.startsWith('nb-') ? `tg-${detail.id}` : `disc-${detail.id}`,
        sourceId: detail.id,
        title: detail.title || parsed.title,
        author: detail.author || parsed.author,
        synopsis: detail.synopsis || parsed.synopsis,
        coverImage: parsed.coverImage || detail.coverUrl,
      };

      onImportBook(finalBook);
      setImportedBook(finalBook);
      setProgress(100);
      setStatusLabel('');
    } catch (err: any) {
      setErrorMsg(err?.message || 'Não foi possível importar.');
    } finally {
      setActionMode('idle');
    }
  };

  const alreadyAdded = importedBook || existingInLibrary;
  const preferredBadge = detail.epubUrl || detail.preferredExt === 'epub' ? 'EPUB' : 'PDF';

  return (
    <div
      className="fixed inset-0 z-[95] flex items-center justify-center bg-black/32 backdrop-blur-[4px] px-5 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] animate-fade-in"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[332px] max-h-[82dvh] overflow-y-auto native-scroll no-scrollbar liquid-glass-premium rounded-[1.85rem] border border-white/15 shadow-[0_20px_50px_rgba(0,0,0,0.45)] p-4 flex flex-col gap-3.5 text-gray-900 dark:text-white"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Minimalist Header with Cover + Title + Close */}
        <div className="flex items-start gap-3">
          <div className="w-[74px] flex-shrink-0">
            <DiscoverCover book={detail} size="card" priority className="rounded-xl" />
          </div>
          <div className="min-w-0 flex-1 pt-0.5">
            <h3 className="font-display font-bold text-[15px] leading-snug text-gray-900 dark:text-white line-clamp-3">
              {detail.title}
            </h3>
            {detail.author && (
              <p className="text-xs text-gray-600 dark:text-white/65 truncate mt-0.5">
                {detail.author}
              </p>
            )}
            <p className="text-[10.5px] font-mono font-medium text-gray-500 dark:text-white/50 mt-1.5 uppercase tracking-wider">
              {preferredBadge}
              {detail.sizeLabel ? ` · ${detail.sizeLabel}` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar"
            className="w-8 h-8 min-h-[32px] min-w-[32px] rounded-full bg-black/[0.08] dark:bg-white/12 hover:bg-black/15 dark:hover:bg-white/20 text-gray-700 dark:text-white/80 flex items-center justify-center transition active:scale-95 flex-shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Synopsis (only when provided by source) */}
        {loadingDetail && !detail.synopsis ? (
          <div className="flex justify-center py-1">
            <Loader2 className="w-3.5 h-3.5 animate-spin text-gray-400 dark:text-white/45" />
          </div>
        ) : detail.synopsis ? (
          <p className="text-[12px] leading-relaxed text-gray-700 dark:text-white/75 text-left max-h-28 overflow-y-auto native-scroll no-scrollbar pr-0.5">
            {detail.synopsis}
          </p>
        ) : (
          <p className="text-[11.5px] leading-snug text-gray-500 dark:text-white/45 italic text-left">
            Sinopse não encontrada para este título e autor.
          </p>
        )}

        {/* Progress */}
        {actionMode !== 'idle' && (
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between text-[11px] text-gray-600 dark:text-white/75">
              <span className="truncate">{statusLabel || 'Processando...'}</span>
              <span className="font-mono text-[10px]">{progress}%</span>
            </div>
            <div className="w-full h-1.5 rounded-full bg-black/10 dark:bg-white/12 overflow-hidden">
              <div
                className="h-full rounded-full transition-all duration-200"
                style={{ width: `${progress}%`, backgroundColor: accentColor || '#3b82f6' }}
              />
            </div>
          </div>
        )}

        {/* Short Error + Retry */}
        {errorMsg && (
          <div className="flex items-center justify-between gap-2 rounded-2xl bg-red-500/15 border border-red-500/30 px-3 py-2 text-[11.5px] text-red-700 dark:text-red-200">
            <span className="truncate flex-1">{errorMsg}</span>
            <button
              type="button"
              onClick={handleImport}
              className="inline-flex items-center gap-1 font-semibold text-white whitespace-nowrap px-2 py-1 rounded-lg bg-red-500/80 hover:bg-red-500 transition"
            >
              <RotateCcw className="w-3 h-3" />
              <span>Tentar</span>
            </button>
          </div>
        )}

        {/* Compact Action Buttons */}
        <div className="grid grid-cols-2 gap-2.5 pt-0.5">
          <button
            type="button"
            disabled={actionMode !== 'idle'}
            onClick={handleDownload}
            className="min-h-[42px] px-3 py-2.5 rounded-2xl bg-black/[0.07] dark:bg-white/12 hover:bg-black/12 dark:hover:bg-white/18 border border-black/[0.08] dark:border-white/12 text-[13px] font-semibold text-gray-900 dark:text-white flex items-center justify-center gap-1.5 transition active:scale-[0.98] disabled:opacity-60"
          >
            {actionMode === 'downloading' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : downloadedOk ? (
              <Check className="w-3.5 h-3.5 text-emerald-500 dark:text-emerald-400" />
            ) : (
              <Download className="w-3.5 h-3.5" />
            )}
            <span>{downloadedOk ? 'Baixado' : 'Baixar'}</span>
          </button>

          {alreadyAdded ? (
            <button
              type="button"
              onClick={() => {
                onOpenBook(alreadyAdded);
                onClose();
              }}
              className="min-h-[42px] px-3 py-2.5 rounded-2xl text-[13px] font-semibold text-white flex items-center justify-center gap-1.5 transition active:scale-[0.98] shadow-md"
              style={{ backgroundColor: accentColor || '#3b82f6' }}
            >
              <BookOpen className="w-3.5 h-3.5" />
              <span>Ler</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={actionMode !== 'idle'}
              onClick={handleImport}
              className="min-h-[42px] px-3 py-2.5 rounded-2xl text-[13px] font-semibold text-white flex items-center justify-center gap-1.5 transition active:scale-[0.98] shadow-md disabled:opacity-60"
              style={{ backgroundColor: accentColor || '#3b82f6' }}
            >
              {actionMode === 'importing' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <BookPlus className="w-3.5 h-3.5" />
              )}
              <span>Importar</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
