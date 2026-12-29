import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import {
  Search,
  BookOpen,
  Loader2,
  RotateCcw,
  X,
  Download,
  BookPlus,
  Check,
  ShieldCheck,
  Phone,
  KeyRound,
} from 'lucide-react';
import { Book } from '../types';
import { parseBookFile } from '../utils/bookParser';
import { getApiUrl } from '../utils/ttsUtils';

interface TelegramBookResult {
  id: string;
  title: string;
  author?: string;
  format: 'PDF' | 'EPUB';
  sizeBytes: number;
  sizeLabel: string;
  fileName: string;
  coverUrl?: string;
  url?: string;
}

interface BookSearchProps {
  accentColor: string;
  libraryBooks?: Book[];
  onImportBook?: (book: Book) => void;
  onOpenBook?: (book: Book) => void;
}

interface ActionNotice {
  type: 'success' | 'info' | 'error';
  text: string;
  retryItem?: TelegramBookResult;
  retryAction?: 'download' | 'import';
}

interface TransferProgress {
  mode: 'download' | 'import';
  percent: number | null;
  label: string;
}

const SEARCH_ROW_HEIGHT = 112;
const SEARCH_ROW_GAP = 12;
const SEARCH_VIRTUALIZE_THRESHOLD = 20;

const QUICK_SUGGESTIONS = [
  'Dom Casmurro',
  'Memórias Póstumas',
  'O Cortiço',
  'A Metamorfose',
  'Drácula',
];

function triggerBlobDownload(blob: Blob, filename: string): void {
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => {
    URL.revokeObjectURL(objectUrl);
  }, 15000);
}

async function fetchCoverAsDataUrl(coverPath: string): Promise<string | undefined> {
  try {
    const res = await fetch(getApiUrl(coverPath));
    if (!res.ok) return undefined;
    const blob = await res.blob();
    if (!blob.type.startsWith('image/') || blob.size === 0) return undefined;
    return await new Promise<string | undefined>((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : undefined);
      reader.onerror = () => resolve(undefined);
      reader.readAsDataURL(blob);
    });
  } catch {
    return undefined;
  }
}

async function downloadFileWithProgress(
  url: string,
  fallbackSizeBytes: number,
  onProgress: (percent: number | null) => void,
  signal?: AbortSignal
): Promise<{ blob: Blob; contentType: string }> {
  const res = await fetch(url, { signal });
  if (!res.ok) {
    let errMsg = 'Falha ao baixar o arquivo do livro.';
    try {
      const data = await res.json();
      if (data?.error) errMsg = String(data.error);
    } catch {
      // Keep default message
    }
    throw new Error(errMsg);
  }

  const contentType = res.headers.get('content-type') || 'application/octet-stream';
  const headerLen = Number(res.headers.get('content-length') || '0');
  const totalBytes = headerLen > 0 ? headerLen : fallbackSizeBytes;

  if (!res.body) {
    const blob = await res.blob();
    onProgress(100);
    return { blob, contentType };
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      received += value.byteLength;
      if (totalBytes > 0) {
        onProgress(Math.min(99, Math.round((received / totalBytes) * 100)));
      } else {
        onProgress(null);
      }
    }
  }

  onProgress(100);
  const blobParts = chunks.map((chunk) => {
    const copy = new Uint8Array(chunk.byteLength);
    copy.set(chunk);
    return copy.buffer;
  });
  return { blob: new Blob(blobParts, { type: contentType }), contentType };
}

const SearchResultCard = React.memo(function SearchResultCard({
  item,
  accentColor,
  transfer,
  importedBook,
  onDownload,
  onImport,
  onOpenImported,
}: {
  item: TelegramBookResult;
  accentColor: string;
  transfer: TransferProgress | null;
  importedBook?: Book;
  onDownload: (item: TelegramBookResult) => void;
  onImport: (item: TelegramBookResult) => void;
  onOpenImported: (book: Book) => void;
}) {
  const [imgError, setImgError] = useState(false);
  const busy = transfer !== null;

  return (
    <div className="w-full min-h-[112px] flex flex-col justify-center p-3 rounded-2xl bg-black/[0.03] dark:bg-white/5 hover:bg-black/[0.05] dark:hover:bg-white/[0.08] border border-black/[0.07] dark:border-white/10 text-left transition duration-200 overflow-hidden">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0 flex-1">
          <div
            className="w-12 h-16 rounded-xl bg-black/[0.04] dark:bg-white/5 border border-black/[0.08] dark:border-white/10 overflow-hidden flex items-center justify-center flex-shrink-0"
            style={{ color: accentColor }}
          >
            {item.coverUrl && !imgError ? (
              <img
                src={item.coverUrl.startsWith('http') ? item.coverUrl : getApiUrl(item.coverUrl)}
                alt={item.title}
                loading="lazy"
                decoding="async"
                onError={() => setImgError(true)}
                className="w-full h-full object-cover"
                referrerPolicy="no-referrer"
              />
            ) : (
              <BookOpen className="w-5 h-5" />
            )}
          </div>

          <div className="min-w-0 flex-1 flex flex-col gap-0.5">
            <span className="font-semibold text-gray-900 dark:text-white truncate text-sm">
              {item.title}
            </span>
            {item.author && (
              <span className="text-xs text-gray-500 dark:text-gray-400 truncate">
                {item.author}
              </span>
            )}
            <div className="flex items-center gap-1.5 mt-1 text-[11px] text-gray-500 dark:text-gray-400 truncate">
              <span className="font-semibold" style={{ color: accentColor }}>
                {item.format}
              </span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">{item.sizeLabel}</span>
            </div>
          </div>
        </div>

        {/* Action buttons */}
        <div className="flex-shrink-0 flex items-center gap-2">
          <button
            type="button"
            onClick={() => onDownload(item)}
            disabled={busy}
            aria-label={`Baixar ${item.title}`}
            className="h-11 px-3 rounded-xl bg-black/[0.05] dark:bg-white/[0.08] hover:bg-black/10 dark:hover:bg-white/15 border border-black/[0.08] dark:border-white/10 text-gray-800 dark:text-gray-100 text-xs font-medium flex items-center justify-center gap-1.5 transition active:scale-95 disabled:opacity-50 whitespace-nowrap"
          >
            {transfer?.mode === 'download' ? (
              <Loader2 className="w-4 h-4 animate-spin flex-shrink-0" />
            ) : (
              <Download className="w-4 h-4 flex-shrink-0" />
            )}
            <span className="hidden sm:inline">Baixar</span>
          </button>

          <button
            type="button"
            onClick={() => (importedBook ? onOpenImported(importedBook) : onImport(item))}
            disabled={busy}
            aria-label={importedBook ? `Abrir ${item.title}` : `Importar ${item.title} para biblioteca`}
            className="h-11 px-3 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1.5 transition active:scale-95 disabled:opacity-60 whitespace-nowrap"
            style={
              importedBook
                ? {
                    backgroundColor: `${accentColor}20`,
                    borderColor: `${accentColor}50`,
                    color: accentColor,
                  }
                : {
                    backgroundColor: accentColor,
                    borderColor: 'transparent',
                    color: '#ffffff',
                  }
            }
          >
            {transfer?.mode === 'import' ? (
              <Loader2 className="w-4 h-4 animate-spin flex-shrink-0" />
            ) : importedBook ? (
              <Check className="w-4 h-4 flex-shrink-0" />
            ) : (
              <BookPlus className="w-4 h-4 flex-shrink-0" />
            )}
            <span>
              {transfer?.mode === 'import'
                ? 'Importando'
                : importedBook
                  ? 'Abrir'
                  : 'Importar'}
            </span>
          </button>
        </div>
      </div>

      {transfer && (
        <div className="mt-2.5 pt-2 border-t border-black/[0.06] dark:border-white/10">
          <div className="flex items-center justify-between text-[11px] text-gray-600 dark:text-gray-300 mb-1">
            <span className="truncate pr-2">{transfer.label}</span>
            {transfer.percent !== null && (
              <span className="font-mono tabular-nums flex-shrink-0">{transfer.percent}%</span>
            )}
          </div>
          <div className="w-full h-1.5 bg-black/10 dark:bg-white/10 rounded-full overflow-hidden">
            <div
              className="h-full rounded-full transition-all duration-200"
              style={{
                width: `${transfer.percent ?? 45}%`,
                backgroundColor: accentColor,
              }}
            />
          </div>
        </div>
      )}
    </div>
  );
});

const BookSearch = React.memo(function BookSearch({
  accentColor,
  libraryBooks = [],
  onImportBook,
  onOpenBook,
}: BookSearchProps) {
  const [selectedSource, setSelectedSource] = useState<string>('telegram');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<TelegramBookResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [transfers, setTransfers] = useState<Record<string, TransferProgress>>({});
  const [notice, setNotice] = useState<ActionNotice | null>(null);

  // Telegram Login State
  const [telegramConfigured, setTelegramConfigured] = useState<boolean | null>(null);
  const [authStep, setAuthStep] = useState<'phone' | 'code'>('phone');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [phoneCode, setPhoneCode] = useState('');
  const [phonePassword, setPhonePassword] = useState('');
  const [flowId, setFlowId] = useState<string | null>(null);
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [generatedSession, setGeneratedSession] = useState<string | null>(null);
  const [copiedSession, setCopiedSession] = useState(false);

  const clientSearchCacheRef = useRef<Map<string, TelegramBookResult[]>>(new Map());
  const activeAbortRef = useRef<AbortController | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const listContainerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [visibleRange, setVisibleRange] = useState<{ start: number; end: number }>({ start: 0, end: 25 });

  const checkTelegramStatus = useCallback(async () => {
    try {
      const res = await fetch(getApiUrl('/api/telegram/status'));
      const data = await res.json();
      setTelegramConfigured(Boolean(data?.configured));
    } catch {
      setTelegramConfigured(false);
    }
  }, []);

  useEffect(() => {
    void checkTelegramStatus();
  }, [checkTelegramStatus]);

  const handleSendCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!phoneNumber || phoneNumber.length < 8) {
      setAuthError('Digite um número de telefone válido com DDI e DDD (ex: +5511999999999)');
      return;
    }
    setAuthLoading(true);
    setAuthError(null);
    try {
      const res = await fetch(getApiUrl('/api/telegram/auth/send-code'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phoneNumber: phoneNumber.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Erro ao enviar código.');
      if (data?.flowId) {
        setFlowId(data.flowId);
        setAuthStep('code');
      }
    } catch (err: any) {
      setAuthError(err?.message || 'Falha ao conectar com o Telegram.');
    } finally {
      setAuthLoading(false);
    }
  };

  const handleSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!phoneCode || !flowId) {
      setAuthError('Digite o código recebido.');
      return;
    }
    setAuthLoading(true);
    setAuthError(null);
    try {
      const res = await fetch(getApiUrl('/api/telegram/auth/sign-in'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          flowId,
          phoneCode: phoneCode.trim(),
          password: phonePassword.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (data?.error?.includes('SESSION_PASSWORD_NEEDED')) {
          setAuthError('Senha de verificação em duas etapas necessária. Insira abaixo.');
          return;
        }
        throw new Error(data?.error || 'Código incorreto.');
      }
      const sessionStr = data?.session || '';
      if (sessionStr) {
        setGeneratedSession(sessionStr);
      }
      setTelegramConfigured(true);
      setNotice({ type: 'success', text: 'Login confirmado com sucesso! Sessão salva automaticamente no servidor.' });
    } catch (err: any) {
      setAuthError(err?.message || 'Código incorreto ou falha ao autenticar.');
    } finally {
      setAuthLoading(false);
    }
  };

  const libraryLookup = useMemo(() => {
    const bySourceId = new Map<string, Book>();
    const byTitleFormat = new Map<string, Book>();
    for (const b of libraryBooks) {
      if (b.sourceId) bySourceId.set(b.sourceId, b);
      if (b.id.startsWith('tg-')) bySourceId.set(b.id.slice(3), b);
      byTitleFormat.set(`${b.title.trim().toLowerCase()}|${b.format}`, b);
    }
    return { bySourceId, byTitleFormat };
  }, [libraryBooks]);

  const findImportedBook = useCallback(
    (item: TelegramBookResult): Book | undefined => {
      return (
        libraryLookup.bySourceId.get(item.id) ||
        libraryLookup.byTitleFormat.get(`${item.title.trim().toLowerCase()}|${item.format}`)
      );
    },
    [libraryLookup]
  );

  const updateVisibleRange = useCallback(() => {
    const scroller = scrollContainerRef.current;
    const listEl = listContainerRef.current;
    if (!scroller || !listEl || results.length <= SEARCH_VIRTUALIZE_THRESHOLD) return;

    const listTop = listEl.offsetTop;
    const scrollTop = scroller.scrollTop;
    const viewportHeight = scroller.clientHeight;
    const stride = SEARCH_ROW_HEIGHT + SEARCH_ROW_GAP;
    const overscan = 4;

    const start = Math.max(0, Math.floor((scrollTop - listTop) / stride) - overscan);
    const end = Math.min(results.length, Math.ceil((scrollTop - listTop + viewportHeight) / stride) + overscan);

    setVisibleRange((prev) => (prev.start === start && prev.end === end ? prev : { start, end }));
  }, [results.length]);

  useEffect(() => {
    updateVisibleRange();
    const scroller = scrollContainerRef.current;
    if (!scroller || results.length <= SEARCH_VIRTUALIZE_THRESHOLD) return;

    let rafId = 0;
    const onScroll = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        updateVisibleRange();
      });
    };

    scroller.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });
    return () => {
      scroller.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [results.length, updateVisibleRange]);

  useEffect(() => {
    const handleScrollTop = (event: Event) => {
      const customEvent = event as CustomEvent<{ tab?: string }>;
      if (customEvent.detail?.tab === 'search') {
        scrollContainerRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
      }
    };
    window.addEventListener('yubooks:scroll-top', handleScrollTop);
    return () => {
      window.removeEventListener('yubooks:scroll-top', handleScrollTop);
      activeAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!notice || notice.type === 'error') return;
    const timer = setTimeout(() => setNotice(null), 5000);
    return () => clearTimeout(timer);
  }, [notice]);

  const executeSearch = useCallback(async (searchTerm: string, source: string) => {
    const trimmed = searchTerm.trim();
    if (trimmed.length < 2) return;

    const cacheKey = `${source}:${trimmed.toLowerCase()}`;
    const cached = clientSearchCacheRef.current.get(cacheKey);
    if (cached) {
      setResults(cached);
      setError(null);
      setNotice(null);
      setSearched(true);
      return;
    }

    activeAbortRef.current?.abort();
    const controller = new AbortController();
    activeAbortRef.current = controller;
    const timeoutId = setTimeout(() => controller.abort(), 15000);

    setLoading(true);
    setError(null);
    setNotice(null);
    setSearched(true);

    try {
      let items: TelegramBookResult[] = [];

      if (source === 'telegram') {
        const res = await fetch(getApiUrl(`/api/telegram/buscar?q=${encodeURIComponent(trimmed)}`), {
          signal: controller.signal,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data?.error || 'Erro ao consultar o canal do Telegram.');
        }
        items = Array.isArray(data?.results) ? data.results : [];
      } else if (source === 'gutenberg') {
        const res = await fetch(`https://gutendex.com/books/?search=${encodeURIComponent(trimmed)}`, {
          signal: controller.signal,
        });
        const data = await res.json().catch(() => ({}));
        const resultsList = Array.isArray(data?.results) ? data.results : [];
        items = resultsList
          .map((book: any, idx: number) => {
            const epubUrl = book.formats?.['application/epub+zip'];
            if (!epubUrl) return null;
            const authorName = book.authors?.[0]?.name || 'Domínio Público';
            return {
              id: `gut-${book.id || idx}`,
              title: book.title || 'Livro sem título',
              author: authorName,
              format: 'EPUB' as const,
              sizeBytes: 2000000,
              sizeLabel: '1,8 MB',
              fileName: `${book.title || 'livro'}.epub`,
              coverUrl: book.formats?.['image/jpeg'],
              url: epubUrl,
            };
          })
          .filter(Boolean);
      } else if (source === 'openlibrary') {
        const res = await fetch(`https://openlibrary.org/search.json?q=${encodeURIComponent(trimmed)}&limit=25`, {
          signal: controller.signal,
        });
        const data = await res.json().catch(() => ({}));
        const docs = Array.isArray(data?.docs) ? data.docs : [];
        items = docs
          .map((doc: any, idx: number) => {
            const title = doc.title;
            const author = doc.author_name?.[0] || 'Autor Desconhecido';
            const coverId = doc.cover_i;
            const coverUrl = coverId ? `https://covers.openlibrary.org/b/id/${coverId}-M.jpg` : undefined;
            const key = doc.key || `ol-${idx}`;
            const downloadUrl = `https://openlibrary.org${key}.epub`;
            return {
              id: `ol-${idx}`,
              title,
              author,
              format: 'EPUB' as const,
              sizeBytes: 2500000,
              sizeLabel: '2,2 MB',
              fileName: `${title}.epub`,
              coverUrl,
              url: downloadUrl,
            };
          })
          .filter((i: any) => i.title);
      } else if (source === 'catalog') {
        try {
          const res = await fetch(getApiUrl('catalogo.json'), { signal: controller.signal });
          const catalog = await res.json().catch(() => []);
          const list = Array.isArray(catalog) ? catalog : [];
          items = list
            .filter((l: any) => l.titulo?.toLowerCase().includes(trimmed.toLowerCase()))
            .map((l: any, idx: number) => ({
              id: `cat-${idx}`,
              title: l.titulo,
              author: l.autor || 'Meu Catálogo',
              format: l.url?.endsWith('.pdf') ? ('PDF' as const) : ('EPUB' as const),
              sizeBytes: 1500000,
              sizeLabel: '1,5 MB',
              fileName: l.titulo + (l.url?.endsWith('.pdf') ? '.pdf' : '.epub'),
              url: l.url,
            }));
        } catch {
          items = [];
        }
      }

      if (clientSearchCacheRef.current.size >= 40) {
        const oldest = clientSearchCacheRef.current.keys().next().value;
        if (oldest) clientSearchCacheRef.current.delete(oldest);
      }
      clientSearchCacheRef.current.set(cacheKey, items);

      if (controller === activeAbortRef.current) {
        setResults(items);
      }
    } catch (err: any) {
      if (err?.name === 'AbortError' && controller !== activeAbortRef.current) {
        return;
      }
      if (err?.name === 'AbortError') {
        setError('A busca demorou mais que o esperado. Tente novamente.');
      } else {
        setError(err?.message || 'Erro ao buscar livros. Tente novamente.');
      }
    } finally {
      clearTimeout(timeoutId);
      if (controller === activeAbortRef.current) {
        setLoading(false);
      }
    }
  }, []);

  const setItemTransfer = useCallback((id: string, value: TransferProgress | null) => {
    setTransfers((prev) => {
      if (!value) {
        const next = { ...prev };
        delete next[id];
        return next;
      }
      return { ...prev, [id]: value };
    });
  }, []);

  const handleDownloadItem = useCallback(
    async (item: TelegramBookResult) => {
      setNotice(null);
      setItemTransfer(item.id, {
        mode: 'download',
        percent: 0,
        label: `Baixando ${item.format}...`,
      });

      try {
        const fileUrl = item.url
          ? item.url
          : getApiUrl(`/api/telegram/arquivo/${encodeURIComponent(item.id)}`);
        const { blob } = await downloadFileWithProgress(
          fileUrl,
          item.sizeBytes,
          (percent) => {
            setItemTransfer(item.id, {
              mode: 'download',
              percent,
              label: percent !== null ? `Baixando ${item.format}...` : 'Baixando arquivo...',
            });
          }
        );

        triggerBlobDownload(blob, item.fileName);
        setNotice({
          type: 'success',
          text: `Download concluído: "${item.fileName}".`,
        });
      } catch (err: any) {
        setNotice({
          type: 'error',
          text: err?.message || `Erro ao baixar "${item.title}".`,
          retryItem: item,
          retryAction: 'download',
        });
      } finally {
        setItemTransfer(item.id, null);
      }
    },
    [setItemTransfer]
  );

  const handleImportItem = useCallback(
    async (item: TelegramBookResult) => {
      if (!onImportBook) return;
      const existing = findImportedBook(item);
      if (existing) {
        onOpenBook?.(existing);
        return;
      }

      setNotice(null);
      setItemTransfer(item.id, {
        mode: 'import',
        percent: 0,
        label: 'Baixando para importar...',
      });

      try {
        const fileUrl = item.url
          ? item.url
          : getApiUrl(`/api/telegram/arquivo/${encodeURIComponent(item.id)}`);
        const { blob, contentType } = await downloadFileWithProgress(
          fileUrl,
          item.sizeBytes,
          (percent) => {
            setItemTransfer(item.id, {
              mode: 'import',
              percent: percent !== null ? Math.round(percent * 0.75) : null,
              label: 'Baixando arquivo do acervo...',
            });
          }
        );

        setItemTransfer(item.id, {
          mode: 'import',
          percent: 82,
          label: 'Identificando capítulos e páginas...',
        });

        const file = new File([blob], item.fileName, {
          type:
            contentType ||
            (item.format === 'PDF' ? 'application/pdf' : 'application/epub+zip'),
        });

        const parsedBook = await parseBookFile(file, (statusMsg) => {
          setItemTransfer(item.id, {
            mode: 'import',
            percent: 90,
            label: statusMsg,
          });
        });

        let coverImage = parsedBook.coverImage;
        if (!coverImage && item.coverUrl) {
          coverImage = await fetchCoverAsDataUrl(item.coverUrl);
        }

        const importedBook: Book = {
          ...parsedBook,
          id: `book-${item.id}`,
          sourceId: item.id,
          title: item.title || parsedBook.title,
          author:
            item.author ||
            (parsedBook.author && parsedBook.author !== 'Autor Importado'
              ? parsedBook.author
              : 'Domínio Público'),
          coverImage,
        };

        onImportBook(importedBook);
        setNotice({
          type: 'success',
          text: `"${importedBook.title}" salvo na biblioteca (${importedBook.totalPages} pág.).`,
        });
      } catch (err: any) {
        setNotice({
          type: 'error',
          text: err?.message || `Erro ao importar "${item.title}".`,
          retryItem: item,
          retryAction: 'import',
        });
      } finally {
        setItemTransfer(item.id, null);
      }
    },
    [findImportedBook, onImportBook, onOpenBook, setItemTransfer]
  );

  const handleOpenImportedBook = useCallback(
    (book: Book) => {
      onOpenBook?.(book);
    },
    [onOpenBook]
  );

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    void executeSearch(query, selectedSource);
  };

  return (
    <div
      ref={scrollContainerRef}
      className="flex-1 overflow-y-auto native-scroll no-scrollbar px-4 md:px-8 pt-[calc(0.9rem+env(safe-area-inset-top))] max-w-4xl mx-auto w-full select-text pb-[calc(var(--nav-height,52px)+var(--miniplayer-offset,0px)+32px+env(safe-area-inset-bottom))]"
    >
      {/* Header */}
      <div className="mb-5 text-center max-w-xl mx-auto">
        <h2 className="font-display font-bold text-2xl text-gray-900 dark:text-white tracking-tight">
          Buscar Obras
        </h2>
        <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
          Explore e importe livros em PDF e EPUB
        </p>
      </div>

      {/* Source Selector */}
      <div className="mb-4 max-w-2xl mx-auto flex flex-col sm:flex-row items-center gap-2">
        <label htmlFor="book-source-select" className="text-xs font-semibold text-gray-600 dark:text-gray-300 w-full sm:w-auto">
          Fonte de livros:
        </label>
        <select
          id="book-source-select"
          value={selectedSource}
          onChange={(e) => {
            setSelectedSource(e.target.value);
            setResults([]);
            setSearched(false);
          }}
          className="flex-1 w-full bg-black/[0.04] dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-xl px-3 py-2 text-xs font-medium text-gray-900 dark:text-white focus:outline-none focus:ring-1"
          style={{ focusRingColor: accentColor } as any}
        >
          <option value="telegram" className="bg-white dark:bg-gray-900">
            Acervo Telegram (@NOSSABIBLIOTECABR5)
          </option>
          <option value="gutenberg" className="bg-white dark:bg-gray-900">
            Project Gutenberg (Gutendex)
          </option>
          <option value="openlibrary" className="bg-white dark:bg-gray-900">
            Open Library
          </option>
          <option value="catalog" className="bg-white dark:bg-gray-900">
            Meu Catálogo Local
          </option>
        </select>
      </div>

      {/* If Telegram is selected and not configured yet, show Telegram activation card above */}
      {selectedSource === 'telegram' && telegramConfigured === false && (
        <div className="max-w-2xl mx-auto mb-6 p-5 rounded-3xl bg-black/[0.03] dark:bg-white/5 border border-black/10 dark:border-white/10 text-center">
          <div
            className="w-11 h-11 rounded-2xl mx-auto mb-2.5 flex items-center justify-center text-white shadow-sm"
            style={{ backgroundColor: accentColor }}
          >
            <ShieldCheck className="w-5 h-5" />
          </div>
          <h3 className="font-bold text-gray-900 dark:text-white text-sm mb-1">
            Conectar canal do Telegram (@NOSSABIBLIOTECABR5)
          </h3>
          <p className="text-xs text-gray-500 dark:text-gray-400 mb-4 max-w-md mx-auto">
            Para ativar as buscas neste canal pela primeira vez, confirme seu número abaixo uma única vez. A sessão é gerada e salva no servidor automaticamente para todos.
          </p>

          {authError && (
            <div className="mb-4 p-2.5 rounded-xl bg-red-500/10 border border-red-500/20 text-xs text-red-600 dark:text-red-300">
              {authError}
            </div>
          )}

          {authStep === 'phone' ? (
            <form onSubmit={handleSendCode} className="flex flex-col gap-2.5 max-w-sm mx-auto">
              <div className="relative flex items-center bg-black/[0.04] dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-xl px-3 py-1">
                <Phone className="w-4 h-4 text-gray-400 mr-2 flex-shrink-0" />
                <input
                  type="text"
                  value={phoneNumber}
                  onChange={(e) => setPhoneNumber(e.target.value)}
                  placeholder="+55 11 99999-9999"
                  className="w-full bg-transparent border-none text-xs py-2 text-gray-900 dark:text-white focus:outline-none"
                  required
                />
              </div>
              <button
                type="submit"
                disabled={authLoading}
                className="w-full py-2.5 rounded-xl text-white font-semibold text-xs transition active:scale-95 flex items-center justify-center gap-2 shadow-sm"
                style={{ backgroundColor: accentColor }}
              >
                {authLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <span>Enviar Código via Telegram</span>}
              </button>
            </form>
          ) : (
            <form onSubmit={handleSignIn} className="flex flex-col gap-2.5 max-w-sm mx-auto">
              <div className="relative flex items-center bg-black/[0.04] dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-xl px-3 py-1">
                <KeyRound className="w-4 h-4 text-gray-400 mr-2 flex-shrink-0" />
                <input
                  type="text"
                  value={phoneCode}
                  onChange={(e) => setPhoneCode(e.target.value)}
                  placeholder="Código de 5 dígitos"
                  className="w-full bg-transparent border-none text-xs py-2 text-gray-900 dark:text-white focus:outline-none"
                  required
                />
              </div>
              <input
                type="password"
                value={phonePassword}
                onChange={(e) => setPhonePassword(e.target.value)}
                placeholder="Senha de 2 etapas (se houver)"
                className="w-full bg-black/[0.04] dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-xl px-3 py-1.5 text-xs text-gray-900 dark:text-white focus:outline-none"
              />
              <button
                type="submit"
                disabled={authLoading}
                className="w-full py-2.5 rounded-xl text-white font-semibold text-xs transition active:scale-95 flex items-center justify-center gap-2 shadow-sm"
                style={{ backgroundColor: accentColor }}
              >
                {authLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <span>Confirmar e Ativar Acervo</span>}
              </button>
            </form>
          )}
        </div>
      )}

      {/* Generated session display with copy button */}
      {generatedSession && (
        <div className="max-w-2xl mx-auto mb-4 p-3 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 flex flex-col sm:flex-row items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 text-emerald-700 dark:text-emerald-300">
            <Check className="w-4 h-4 flex-shrink-0" />
            <span className="font-medium">Sessão do Telegram ativa e salva no servidor!</span>
          </div>
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard.writeText(generatedSession);
              setCopiedSession(true);
              setTimeout(() => setCopiedSession(false), 3000);
            }}
            className="px-2.5 py-1 rounded-lg bg-emerald-600 text-white font-semibold flex items-center gap-1.5 text-[11px] flex-shrink-0"
          >
            {copiedSession ? 'Copiado!' : 'Copiar Sessão'}
          </button>
        </div>
      )}
          {/* Search Form */}
          <form onSubmit={handleSearch} className="mb-4 max-w-2xl mx-auto">
            <div className="relative flex items-center bg-black/[0.04] dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-full pl-4 pr-1.5 py-1 focus-within:border-black/25 dark:focus-within:border-white/25 transition duration-200">
              <input
                ref={inputRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Título ou autor..."
                className="flex-1 min-w-0 bg-transparent border-none text-base text-gray-900 dark:text-white placeholder-gray-500 focus:outline-none focus:ring-0 pr-2 py-2.5"
              />
              {query.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setQuery('');
                    inputRef.current?.focus();
                  }}
                  aria-label="Limpar busca"
                  className="w-8 h-8 mr-1 rounded-full text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white hover:bg-black/[0.06] dark:hover:bg-white/10 transition flex items-center justify-center flex-shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
              <button
                type="submit"
                disabled={loading || query.trim().length < 2}
                aria-label="Buscar"
                className="w-10 h-10 rounded-full font-medium text-white transition flex items-center justify-center flex-shrink-0 disabled:opacity-50 disabled:cursor-not-allowed shadow-sm"
                style={{ backgroundColor: accentColor }}
              >
                {loading ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Search className="w-4 h-4" />
                )}
              </button>
            </div>
          </form>

          {/* Notice with optional retry button */}
          {notice && (
            <div
              className={`mb-4 max-w-2xl mx-auto px-4 py-2.5 rounded-2xl border text-xs font-medium flex items-center justify-between gap-2 ${
                notice.type === 'success'
                  ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-700 dark:text-emerald-300'
                  : notice.type === 'error'
                    ? 'bg-red-500/10 border-red-500/25 text-red-700 dark:text-red-300'
                    : 'bg-blue-500/10 border-blue-500/25 text-blue-700 dark:text-blue-300'
              }`}
            >
              <span className="min-w-0 flex-1">{notice.text}</span>
              <div className="flex items-center gap-1.5 flex-shrink-0">
                {notice.retryItem && notice.retryAction && (
                  <button
                    type="button"
                    onClick={() => {
                      const item = notice.retryItem!;
                      if (notice.retryAction === 'download') void handleDownloadItem(item);
                      else void handleImportItem(item);
                    }}
                    className="px-2.5 py-1 rounded-lg bg-black/10 dark:bg-white/15 hover:bg-black/15 dark:hover:bg-white/25 transition flex items-center gap-1 font-semibold"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>Tentar novamente</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setNotice(null)}
                  aria-label="Fechar aviso"
                  className="p-1 rounded-full hover:bg-black/10 dark:hover:bg-white/10 transition"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}

          {/* Quick Suggestions */}
          {!searched && (
            <div className="flex flex-wrap justify-center gap-2 mb-6 max-w-2xl mx-auto">
              {QUICK_SUGGESTIONS.map((term) => (
                <button
                  key={term}
                  type="button"
                  onClick={() => {
                    setQuery(term);
                    void executeSearch(term, selectedSource);
                  }}
                  className="px-3 py-2 rounded-full text-xs bg-black/[0.04] dark:bg-white/5 hover:bg-black/[0.08] dark:hover:bg-white/10 border border-black/[0.08] dark:border-white/10 text-gray-700 dark:text-gray-300 transition"
                >
                  {term}
                </button>
              ))}
            </div>
          )}

          {/* Results Area */}
          <div className="max-w-2xl mx-auto">
            {loading ? (
              <div className="flex flex-col items-center justify-center py-16 gap-3">
                <Loader2 className="w-8 h-8 animate-spin" style={{ color: accentColor }} />
                <span className="text-sm text-gray-500 dark:text-gray-400 font-medium">
                  Buscando obras...
                </span>
              </div>
            ) : error ? (
              <div className="text-center py-10 bg-red-500/10 border border-red-500/20 rounded-2xl p-6 flex flex-col items-center gap-3">
                <span className="text-sm text-red-600 dark:text-red-300">{error}</span>
                <button
                  type="button"
                  onClick={() => void executeSearch(query, selectedSource)}
                  className="px-4 py-2.5 rounded-xl bg-black/[0.06] dark:bg-white/10 hover:bg-black/10 dark:hover:bg-white/15 text-xs font-medium text-gray-900 dark:text-white flex items-center gap-1.5 transition"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Tentar novamente</span>
                </button>
              </div>
            ) : results.length > 0 ? (
              <div className="flex flex-col gap-3">
                <div className="flex items-center justify-between mb-1">
                  <h3 className="text-xs font-semibold text-gray-500 dark:text-gray-400">
                    {results.length} {results.length === 1 ? 'resultado' : 'resultados'}
                  </h3>
                </div>

                {results.length > SEARCH_VIRTUALIZE_THRESHOLD ? (
                  <div
                    ref={listContainerRef}
                    className="relative w-full"
                    style={{ height: `${results.length * (SEARCH_ROW_HEIGHT + SEARCH_ROW_GAP) - SEARCH_ROW_GAP}px` }}
                  >
                    <div
                      className="flex flex-col gap-3 absolute left-0 right-0"
                      style={{ top: `${visibleRange.start * (SEARCH_ROW_HEIGHT + SEARCH_ROW_GAP)}px` }}
                    >
                      {results.slice(visibleRange.start, visibleRange.end).map((item) => (
                        <SearchResultCard
                          key={item.id}
                          item={item}
                          accentColor={accentColor}
                          transfer={transfers[item.id] || null}
                          importedBook={findImportedBook(item)}
                          onDownload={handleDownloadItem}
                          onImport={handleImportItem}
                          onOpenImported={handleOpenImportedBook}
                        />
                      ))}
                    </div>
                  </div>
                ) : (
                  results.map((item) => (
                    <SearchResultCard
                      key={item.id}
                      item={item}
                      accentColor={accentColor}
                      transfer={transfers[item.id] || null}
                      importedBook={findImportedBook(item)}
                      onDownload={handleDownloadItem}
                      onImport={handleImportItem}
                      onOpenImported={handleOpenImportedBook}
                    />
                  ))
                )}
              </div>
            ) : searched ? (
              <div className="text-center py-16 bg-black/[0.03] dark:bg-white/5 rounded-2xl border border-black/[0.06] dark:border-white/5 px-4">
                <p className="text-gray-700 dark:text-gray-300 text-sm font-medium">
                  Nenhum livro encontrado para &ldquo;{query.trim()}&rdquo;.
                </p>
                <p className="text-xs text-gray-500 mt-1">
                  Verifique a ortografia ou tente buscar por outro termo.
                </p>
              </div>
            ) : (
              <div className="text-center py-20">
                <div className="w-16 h-16 bg-black/[0.04] dark:bg-white/5 rounded-full flex items-center justify-center mx-auto mb-4 border border-black/[0.06] dark:border-white/5">
                  <Search className="w-6 h-6 text-gray-500 dark:text-gray-400" />
                </div>
                <p className="text-gray-600 dark:text-gray-400 text-sm font-medium">
                  Selecione a fonte e digite o título ou autor para buscar
                </p>
              </div>
            )}
          </div>
        </div>
      );
    });

export default BookSearch;
