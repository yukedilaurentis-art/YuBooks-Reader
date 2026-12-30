import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Compass,
  Loader2,
  Search,
  Send,
  X,
} from 'lucide-react';
import { Book } from '../types';
import { useAuth } from '../contexts/AuthContext';
import { getApiUrl } from '../utils/ttsUtils';
import {
  fetchAuthedImageBlobUrl,
  fetchTelegramChannels,
  searchUserTelegram,
  type UserTelegramChannel,
} from '../utils/telegramClient';
import DiscoverCover, { DiscoverBookItem } from './DiscoverCover';
import BookDetailSheet from './BookDetailSheet';

interface BookSearchProps {
  accentColor: string;
  libraryBooks: Book[];
  onImportBook: (book: Book) => void;
  onOpenBook: (book: Book) => void;
}

type DiscoverMode = 'recomendados' | 'generos' | 'mais_lidos' | 'novidades';

const PUBLIC_SOURCES = [
  'Nossa Biblioteca',
  'Project Gutenberg',
  'Wikisource',
  'Domínio Público',
  'Brasiliana USP',
  'Biblioteca Nacional',
  'SciELO Livros',
  'Edições Câmara',
  'Senado',
  'Internet Archive',
] as const;

const SEARCH_ORDER_SOURCES = PUBLIC_SOURCES;

function isNossaBibliotecaLabel(value?: string | null): boolean {
  if (!value) return false;
  const norm = value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  return norm.includes('nossa biblioteca') || norm.includes('nossabiblioteca');
}

const GENRE_ROWS: Array<{ slug: string; label: string }> = [
  { slug: 'para_voce', label: 'Para você' },
  { slug: 'classicos_brasileiros', label: 'Clássicos brasileiros' },
  { slug: 'terror', label: 'Terror' },
  { slug: 'romance', label: 'Romance' },
  { slug: 'fantasia', label: 'Fantasia' },
  { slug: 'misterio', label: 'Mistério' },
  { slug: 'poesia', label: 'Poesia' },
  { slug: 'livros_curtos', label: 'Livros curtos' },
  { slug: 'autores_brasileiros', label: 'Autores brasileiros' },
  { slug: 'historia_brasil', label: 'História do Brasil' },
  { slug: 'ciencia', label: 'Ciência' },
  { slug: 'filosofia', label: 'Filosofia' },
  { slug: 'infantil', label: 'Infantil' },
];

const MODE_TABS: Array<{ id: DiscoverMode; label: string }> = [
  { id: 'recomendados', label: 'Recomendados' },
  { id: 'generos', label: 'Gêneros' },
  { id: 'mais_lidos', label: 'Mais Lidos' },
  { id: 'novidades', label: 'Novidades' },
];

// Client-side caches for instant tab switching & smooth scrolling
const genreMemoryCache = new Map<string, { books: DiscoverBookItem[]; hasMore: boolean; offset: number }>();
const searchMemoryCache = new Map<string, DiscoverBookItem[]>();

function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function dedupeAndSortClient(items: DiscoverBookItem[], query?: string): DiscoverBookItem[] {
  const rank = (b: DiscoverBookItem) => {
    let s = 0;
    if (isNossaBibliotecaLabel(b.source) || isNossaBibliotecaLabel(b.channelTitle)) s += 20000;
    else if (b.isTelegramPriority) s += 10000;
    if (b.preferredExt === 'epub' || b.epubUrl) s += 500;
    if (b.coverUrl) s += 250;
    if (b.downloadUrl) s += 120;
    if (b.synopsis) s += 60;
    s += Math.min(200, Math.round((b.popularity || 0) / 50));
    return s;
  };

  const map = new Map<string, DiscoverBookItem>();
  for (const item of items) {
    const tKey = normalizeText(item.title).slice(0, 60);
    if (!tKey) continue;
    const aKey = normalizeText(item.author).split(' ').slice(-1)[0] || '';
    const key = `${tKey}|${aKey}`;
    const existing = map.get(key);
    if (!existing || rank(item) > rank(existing)) {
      map.set(key, existing ? {
        ...item,
        coverUrl: item.coverUrl || existing.coverUrl,
        synopsis: item.synopsis || existing.synopsis,
        author: item.author || existing.author,
      } : item);
    } else if (existing) {
      if (!existing.coverUrl && item.coverUrl) existing.coverUrl = item.coverUrl;
      if (!existing.synopsis && item.synopsis) existing.synopsis = item.synopsis;
      if (!existing.author && item.author) existing.author = item.author;
    }
  }

  const normQ = query ? normalizeText(query) : '';
  const tokens = normQ ? normQ.split(' ').filter((t) => t.length >= 2) : [];

  return Array.from(map.values()).sort((a, b) => {
    const score = (x: DiscoverBookItem) => {
      let s = 0;
      if (isNossaBibliotecaLabel(x.source) || isNossaBibliotecaLabel(x.channelTitle)) s += 200000;
      else if (x.isTelegramPriority) s += 100000;
      if (normQ) {
        const nt = normalizeText(x.title);
        const na = normalizeText(x.author);
        if (nt === normQ) s += 5000;
        else if (nt.includes(normQ)) s += 2500;
        else if (na.includes(normQ)) s += 1800;
        s += tokens.filter((t) => nt.includes(t) || na.includes(t)).length * 400;
      }
      if (x.coverUrl) s += 300;
      if (x.preferredExt === 'epub' || x.epubUrl) s += 200;
      s += Math.min(250, Math.round((x.popularity || 0) / 40));
      return s;
    };
    return score(b) - score(a);
  });
}

// ---- Lazy Horizontal Carousel Row ----
interface GenreRowProps {
  slug: string;
  label: string;
  mode: DiscoverMode;
  librarySignature: string;
  libraryPayload: Array<{ title: string; author: string; collection: string; synopsis: string }>;
  onSelectBook: (book: DiscoverBookItem) => void;
  onExpandGenre: (slug: string, label: string) => void;
  initiallyVisible?: boolean;
}

const GenreRow = React.memo(function GenreRow({
  slug,
  label,
  mode,
  librarySignature,
  libraryPayload,
  onSelectBook,
  onExpandGenre,
  initiallyVisible = false,
}: GenreRowProps) {
  const effectiveMode = mode === 'generos' ? 'recomendados' : mode;
  const cacheKey =
    slug === 'para_voce'
      ? `para_voce|${librarySignature}`
      : `${slug}|${effectiveMode}`;

  const [inView, setInView] = useState(initiallyVisible);
  const [books, setBooks] = useState<DiscoverBookItem[]>(() => genreMemoryCache.get(cacheKey)?.books || []);
  const [hasMore, setHasMore] = useState<boolean>(() => genreMemoryCache.get(cacheKey)?.hasMore ?? true);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);

  const rowRef = useRef<HTMLElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const loadingRef = useRef(false);

  useEffect(() => {
    if (inView) return;
    const node = rowRef.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setInView(true);
          observer.disconnect();
        }
      },
      { rootMargin: '260px 0px' }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [inView]);

  const fetchPage = useCallback(
    async (offset: number, append: boolean) => {
      if (loadingRef.current) return;
      loadingRef.current = true;
      if (append) setLoadingMore(true);
      else setLoading(true);

      try {
        let fetchedBooks: DiscoverBookItem[] = [];
        let nextHasMore = false;

        if (slug === 'para_voce') {
          const res = await fetch(getApiUrl('/api/discover/recommended'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              library: libraryPayload,
              offset,
              limit: 12,
            }),
          });
          if (res.ok) {
            const data = await res.json();
            fetchedBooks = Array.isArray(data?.books) ? data.books : [];
            nextHasMore = Boolean(data?.hasMore);
          }
        } else {
          const res = await fetch(
            getApiUrl(
              `/api/discover/genre/${encodeURIComponent(slug)}?offset=${offset}&limit=12&mode=${effectiveMode}`
            )
          );
          if (res.ok) {
            const data = await res.json();
            fetchedBooks = Array.isArray(data?.books) ? data.books : [];
            nextHasMore = Boolean(data?.hasMore);
          }
        }

        setBooks((prev) => {
          const next = append ? dedupeAndSortClient([...prev, ...fetchedBooks]) : dedupeAndSortClient(fetchedBooks);
          genreMemoryCache.set(cacheKey, {
            books: next,
            hasMore: nextHasMore,
            offset: offset + fetchedBooks.length,
          });
          return next;
        });
        setHasMore(nextHasMore);
      } catch {
        setHasMore(false);
      } finally {
        loadingRef.current = false;
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [cacheKey, effectiveMode, libraryPayload, slug]
  );

  useEffect(() => {
    if (!inView) return;
    const cached = genreMemoryCache.get(cacheKey);
    if (cached && cached.books.length > 0) {
      setBooks(cached.books);
      setHasMore(cached.hasMore);
      return;
    }
    void fetchPage(0, false);
  }, [cacheKey, fetchPage, inView]);

  const handleHorizontalScroll = () => {
    const el = trackRef.current;
    if (!el || loadingRef.current || !hasMore) return;
    const remaining = el.scrollWidth - el.scrollLeft - el.clientWidth;
    if (remaining < 320) {
      const cached = genreMemoryCache.get(cacheKey);
      const nextOffset = cached?.offset ?? books.length;
      void fetchPage(nextOffset, true);
    }
  };

  if (!loading && inView && books.length === 0) {
    return null;
  }

  return (
    <section ref={rowRef} className="flex flex-col gap-2.5">
      <button
        type="button"
        onClick={() => onExpandGenre(slug, label)}
        className="w-full flex items-center justify-between px-4 md:px-6 text-left group min-h-[34px]"
      >
        <h3 className="font-display font-bold text-[18px] tracking-tight text-gray-900 dark:text-white group-hover:opacity-85 transition">
          {label}
        </h3>
        <ChevronRight className="w-4 h-4 text-gray-400 dark:text-white/75 group-hover:translate-x-0.5 transition-transform" />
      </button>

      <div
        ref={trackRef}
        onScroll={handleHorizontalScroll}
        className="flex gap-2.5 overflow-x-auto no-scrollbar px-4 md:px-6 pb-0.5 snap-x snap-mandatory scroll-pl-4"
        style={{ WebkitOverflowScrolling: 'touch' }}
      >
        {loading && books.length === 0
          ? Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="w-[114px] sm:w-[132px] md:w-[144px] flex-shrink-0">
                <div className="aspect-[2/3] rounded-[14px] bg-black/[0.06] dark:bg-white/[0.07] animate-pulse" />
              </div>
            ))
          : books.map((book, idx) => (
              <button
                key={`${slug}-${book.id}`}
                type="button"
                onClick={() => onSelectBook(book)}
                aria-label={book.author ? `${book.title} — ${book.author}` : book.title}
                className="w-[114px] sm:w-[132px] md:w-[144px] flex-shrink-0 snap-start group active:scale-[0.97] transition-transform focus:outline-none"
              >
                <DiscoverCover
                  book={book}
                  priority={inView && idx < (initiallyVisible ? 6 : 4)}
                  className="w-full rounded-[14px] ring-1 ring-white/12"
                />
              </button>
            ))}

        {loadingMore && (
          <div className="w-12 flex-shrink-0 flex items-center justify-center">
            <Loader2 className="w-4 h-4 animate-spin text-purple-400/75" />
          </div>
        )}
      </div>
    </section>
  );
});

export default function BookSearch({
  accentColor,
  libraryBooks,
  onImportBook,
  onOpenBook,
}: BookSearchProps) {
  const { user } = useAuth();
  const [mode, setMode] = useState<DiscoverMode>('recomendados');
  const [queryInput, setQueryInput] = useState('');
  const [activeQuery, setActiveQuery] = useState('');
  const [selectedSource, setSelectedSource] = useState<string>('Todos');
  const [selectedChannelId, setSelectedChannelId] = useState<string | null>(null);
  const [showSourceMenu, setShowSourceMenu] = useState(false);

  // User's connected Telegram channels & authenticated photos
  const [telegramChannels, setTelegramChannels] = useState<UserTelegramChannel[]>([]);
  const [channelPhotos, setChannelPhotos] = useState<Record<string, string>>({});
  const [channelFilteredResults, setChannelFilteredResults] = useState<DiscoverBookItem[] | null>(null);
  const [channelFilterLoading, setChannelFilterLoading] = useState(false);

  // Expanded genre grid view (when tapping a row's title/arrow)
  const [expandedGenre, setExpandedGenre] = useState<{ slug: string; label: string } | null>(null);
  const [expandedBooks, setExpandedBooks] = useState<DiscoverBookItem[]>([]);
  const [expandedHasMore, setExpandedHasMore] = useState(false);
  const [expandedLoading, setExpandedLoading] = useState(false);

  // Search streaming results
  const [rawSearchResults, setRawSearchResults] = useState<DiscoverBookItem[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [sourcesPending, setSourcesPending] = useState(0);

  // Selected book for detail sheet
  const [selectedBook, setSelectedBook] = useState<DiscoverBookItem | null>(null);

  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const searchRunIdRef = useRef(0);
  const abortControllersRef = useRef<AbortController[]>([]);

  const libraryPayload = useMemo(
    () =>
      libraryBooks.slice(0, 20).map((b) => ({
        title: b.title || '',
        author: b.author || '',
        collection: b.collection || '',
        synopsis: (b.synopsis || '').slice(0, 140),
      })),
    [libraryBooks]
  );

  const librarySignature = useMemo(
    () =>
      libraryBooks
        .slice(0, 15)
        .map((b) => b.id)
        .sort()
        .join(','),
    [libraryBooks]
  );

  useEffect(() => {
    const handleScrollTop = (event: Event) => {
      const customEvent = event as CustomEvent<{ tab?: string }>;
      if (customEvent.detail?.tab === 'search') {
        scrollContainerRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
      }
    };
    window.addEventListener('yubooks:scroll-top', handleScrollTop);
    return () => window.removeEventListener('yubooks:scroll-top', handleScrollTop);
  }, []);

  useEffect(() => {
    return () => {
      for (const ac of abortControllersRef.current) ac.abort();
    };
  }, []);

  const loadConnectedChannels = useCallback(async () => {
    if (!user || !user.emailVerified) {
      setTelegramChannels([]);
      setChannelPhotos({});
      return;
    }
    const channels = await fetchTelegramChannels();
    const sortedChannels = [...channels].sort((a, b) => {
      const aNb = isNossaBibliotecaLabel(a.username) || isNossaBibliotecaLabel(a.title) ? 1 : 0;
      const bNb = isNossaBibliotecaLabel(b.username) || isNossaBibliotecaLabel(b.title) ? 1 : 0;
      return bNb - aNb;
    });
    setTelegramChannels(sortedChannels);
    sortedChannels.forEach((ch) => {
      if (!ch.hasPhoto) return;
      const photoPath = `/api/telegram/channel-photo/${encodeURIComponent(ch.id)}`;
      void fetchAuthedImageBlobUrl(photoPath).then((url) => {
        if (!url) return;
        setChannelPhotos((prev) => (prev[ch.id] === url ? prev : { ...prev, [ch.id]: url }));
      });
    });
  }, [user]);

  useEffect(() => {
    void loadConnectedChannels();
  }, [loadConnectedChannels]);

  useEffect(() => {
    const onTelegramChanged = () => {
      searchMemoryCache.clear();
      setSelectedChannelId(null);
      setSelectedSource('Todos');
      setChannelFilteredResults(null);
      void loadConnectedChannels();
    };
    window.addEventListener('yubooks:telegram-changed', onTelegramChanged);
    return () => window.removeEventListener('yubooks:telegram-changed', onTelegramChanged);
  }, [loadConnectedChannels]);

  // Reorder visible rows based on selected filter tab
  const orderedRows = useMemo(() => {
    if (mode === 'generos') {
      return GENRE_ROWS.filter((r) => r.slug !== 'para_voce');
    }
    if (mode === 'mais_lidos') {
      return [
        GENRE_ROWS.find((r) => r.slug === 'classicos_brasileiros')!,
        GENRE_ROWS.find((r) => r.slug === 'romance')!,
        GENRE_ROWS.find((r) => r.slug === 'terror')!,
        GENRE_ROWS.find((r) => r.slug === 'misterio')!,
        GENRE_ROWS.find((r) => r.slug === 'fantasia')!,
        ...GENRE_ROWS.filter(
          (r) =>
            !['para_voce', 'classicos_brasileiros', 'romance', 'terror', 'misterio', 'fantasia'].includes(
              r.slug
            )
        ),
      ];
    }
    if (mode === 'novidades') {
      return [
        GENRE_ROWS.find((r) => r.slug === 'historia_brasil')!,
        GENRE_ROWS.find((r) => r.slug === 'ciencia')!,
        GENRE_ROWS.find((r) => r.slug === 'filosofia')!,
        GENRE_ROWS.find((r) => r.slug === 'autores_brasileiros')!,
        ...GENRE_ROWS.filter(
          (r) =>
            !['para_voce', 'historia_brasil', 'ciencia', 'filosofia', 'autores_brasileiros'].includes(
              r.slug
            )
        ),
      ];
    }
    return GENRE_ROWS;
  }, [mode]);

  const executeSearch = useCallback((rawTerm: string) => {
    const trimmed = rawTerm.trim();
    if (trimmed.length < 2) {
      return;
    }

    for (const ac of abortControllersRef.current) ac.abort();
    abortControllersRef.current = [];

    const runId = ++searchRunIdRef.current;
    setExpandedGenre(null);
    setActiveQuery(trimmed);
    setSelectedSource('Todos');
    setSelectedChannelId(null);
    setChannelFilteredResults(null);
    setChannelFilterLoading(false);
    setShowSourceMenu(false);
    scrollContainerRef.current?.scrollTo({ top: 0, behavior: 'smooth' });

    const normKey = `${normalizeText(trimmed)}|tg:${telegramChannels.length}`;
    const cached = searchMemoryCache.get(normKey);
    if (cached && cached.length > 0) {
      setRawSearchResults(cached);
      setIsSearching(false);
      setSourcesPending(0);
      return;
    }

    setRawSearchResults([]);
    setIsSearching(true);
    const hasTelegram = telegramChannels.length > 0;
    setSourcesPending(SEARCH_ORDER_SOURCES.length + (hasTelegram ? 1 : 0));

    let accumulated: DiscoverBookItem[] = [];

    const finishOneSource = () => {
      if (searchRunIdRef.current !== runId) return;
      setSourcesPending((prev) => {
        const next = Math.max(0, prev - 1);
        if (next === 0) setIsSearching(false);
        return next;
      });
    };

    // User's connected Telegram channels (prioritized first in Todos)
    if (hasTelegram) {
      const tgController = new AbortController();
      abortControllersRef.current.push(tgController);
      searchUserTelegram(trimmed, undefined, tgController.signal)
        .then((items) => {
          if (searchRunIdRef.current !== runId) return;
          if (items.length > 0) {
            accumulated = dedupeAndSortClient([...accumulated, ...items], trimmed);
            setRawSearchResults(accumulated);
            searchMemoryCache.set(normKey, accumulated);
          }
        })
        .catch(() => {
          // Ignore Telegram search error so public sources continue cleanly
        })
        .finally(finishOneSource);
    }

    // Fire every public source independently so fastest sources appear immediately without wiping earlier results
    SEARCH_ORDER_SOURCES.forEach((source) => {
      const controller = new AbortController();
      abortControllersRef.current.push(controller);

      fetch(
        getApiUrl(
          `/api/discover/search-source?q=${encodeURIComponent(trimmed)}&source=${encodeURIComponent(
            source
          )}`
        ),
        { signal: controller.signal }
      )
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (searchRunIdRef.current !== runId) return;
          const items: DiscoverBookItem[] = Array.isArray(data?.results) ? data.results : [];
          if (items.length > 0) {
            accumulated = dedupeAndSortClient([...accumulated, ...items], trimmed);
            setRawSearchResults(accumulated);
            searchMemoryCache.set(normKey, accumulated);
          }
        })
        .catch(() => {
          // Individual source failures never break search
        })
        .finally(finishOneSource);
    });
  }, [telegramChannels.length]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    inputRef.current?.blur();
    executeSearch(queryInput);
  };

  const handleClearSearch = () => {
    for (const ac of abortControllersRef.current) ac.abort();
    abortControllersRef.current = [];
    searchRunIdRef.current += 1;
    setQueryInput('');
    setActiveQuery('');
    setSelectedSource('Todos');
    setSelectedChannelId(null);
    setChannelFilteredResults(null);
    setChannelFilterLoading(false);
    setShowSourceMenu(false);
    setRawSearchResults([]);
    setIsSearching(false);
    setSourcesPending(0);
    setExpandedGenre(null);
  };

  const handleSelectTelegramChannel = (ch: UserTelegramChannel) => {
    setSelectedChannelId(ch.id);
    setSelectedSource(ch.title);
    setShowSourceMenu(false);
    const localMatches = rawSearchResults.filter((item) => item.channelId === ch.id);
    setChannelFilteredResults(localMatches);
    if (!activeQuery.trim()) return;
    setChannelFilterLoading(true);
    void searchUserTelegram(activeQuery.trim(), ch.id)
      .then((items) => {
        setChannelFilteredResults(dedupeAndSortClient(items, activeQuery));
      })
      .catch(() => {
        // Keep localMatches
      })
      .finally(() => setChannelFilterLoading(false));
  };

  const visibleSearchResults = useMemo(() => {
    if (selectedChannelId) {
      if (channelFilteredResults) return channelFilteredResults;
      return rawSearchResults.filter((item) => item.channelId === selectedChannelId);
    }
    if (selectedSource === 'Todos') {
      return dedupeAndSortClient(rawSearchResults, activeQuery);
    }
    return rawSearchResults.filter(
      (item) => item.source.toLowerCase() === selectedSource.toLowerCase()
    );
  }, [rawSearchResults, selectedSource, selectedChannelId, channelFilteredResults, activeQuery]);

  const handleExpandGenre = useCallback(
    async (slug: string, label: string) => {
      setExpandedGenre({ slug, label });
      setActiveQuery('');
      setShowSourceMenu(false);
      scrollContainerRef.current?.scrollTo({ top: 0, behavior: 'smooth' });

      const effectiveMode = mode === 'generos' ? 'recomendados' : mode;
      const cacheKey = slug === 'para_voce' ? `para_voce|${librarySignature}` : `${slug}|${effectiveMode}`;
      const cached = genreMemoryCache.get(cacheKey);
      if (cached && cached.books.length > 0) {
        setExpandedBooks(cached.books);
        setExpandedHasMore(cached.hasMore);
        return;
      }

      setExpandedLoading(true);
      setExpandedBooks([]);
      try {
        if (slug === 'para_voce') {
          const res = await fetch(getApiUrl('/api/discover/recommended'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ library: libraryPayload, offset: 0, limit: 24 }),
          });
          if (res.ok) {
            const data = await res.json();
            setExpandedBooks(Array.isArray(data?.books) ? data.books : []);
            setExpandedHasMore(Boolean(data?.hasMore));
          }
        } else {
          const res = await fetch(
            getApiUrl(
              `/api/discover/genre/${encodeURIComponent(slug)}?offset=0&limit=24&mode=${effectiveMode}`
            )
          );
          if (res.ok) {
            const data = await res.json();
            setExpandedBooks(Array.isArray(data?.books) ? data.books : []);
            setExpandedHasMore(Boolean(data?.hasMore));
          }
        }
      } catch {
        setExpandedHasMore(false);
      } finally {
        setExpandedLoading(false);
      }
    },
    [libraryPayload, librarySignature, mode]
  );

  const handleLoadMoreExpanded = async () => {
    if (!expandedGenre || expandedLoading) return;
    setExpandedLoading(true);
    try {
      const effectiveMode = mode === 'generos' ? 'recomendados' : mode;
      const offset = expandedBooks.length;
      if (expandedGenre.slug === 'para_voce') {
        const res = await fetch(getApiUrl('/api/discover/recommended'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ library: libraryPayload, offset, limit: 18 }),
        });
        if (res.ok) {
          const data = await res.json();
          const more = Array.isArray(data?.books) ? data.books : [];
          setExpandedBooks((prev) => dedupeAndSortClient([...prev, ...more]));
          setExpandedHasMore(Boolean(data?.hasMore));
        }
      } else {
        const res = await fetch(
          getApiUrl(
            `/api/discover/genre/${encodeURIComponent(
              expandedGenre.slug
            )}?offset=${offset}&limit=18&mode=${effectiveMode}`
          )
        );
        if (res.ok) {
          const data = await res.json();
          const more = Array.isArray(data?.books) ? data.books : [];
          setExpandedBooks((prev) => dedupeAndSortClient([...prev, ...more]));
          setExpandedHasMore(Boolean(data?.hasMore));
        }
      }
    } catch {
      setExpandedHasMore(false);
    } finally {
      setExpandedLoading(false);
    }
  };

  const pillAccent = accentColor || '#9333ea';

  return (
    <div
      ref={scrollContainerRef}
      className="flex-1 w-full overflow-y-auto native-scroll no-scrollbar pt-[calc(0.9rem+env(safe-area-inset-top))] pb-[calc(var(--nav-height,60px)+var(--miniplayer-offset,0px)+52px+env(safe-area-inset-bottom))]"
      onClick={() => {
        if (showSourceMenu) setShowSourceMenu(false);
      }}
    >
      <div className="max-w-5xl mx-auto flex flex-col gap-5">
        {/* Top Header + Search */}
        <div className="px-4 md:px-6 flex flex-col gap-3.5">
          <div className="flex items-center gap-2.5">
            {expandedGenre || activeQuery ? (
              <button
                type="button"
                onClick={handleClearSearch}
                aria-label="Voltar"
                className="w-9 h-9 -ml-1 rounded-full bg-black/[0.06] dark:bg-white/10 text-gray-800 dark:text-white flex items-center justify-center transition active:scale-95"
              >
                <ChevronLeft className="w-5 h-5" />
              </button>
            ) : (
              <Compass
                className="w-6 h-6 text-gray-900 dark:text-white/95 flex-shrink-0"
                strokeWidth={1.75}
              />
            )}
            <h1 className="font-display font-bold text-[25px] tracking-tight text-gray-900 dark:text-white leading-none">
              Explorar
            </h1>
          </div>

          {/* Single Unified Rounded Search Bar with Embedded Circular Search Button */}
          <form onSubmit={handleSubmit} className="w-full">
            <div className="relative flex items-center rounded-full bg-black/[0.05] dark:bg-white/[0.07] border border-black/[0.09] dark:border-white/[0.12] pl-4 pr-1.5 h-[50px] focus-within:border-white/25 transition">
              <input
                ref={inputRef}
                type="text"
                value={queryInput}
                onChange={(e) => setQueryInput(e.target.value)}
                placeholder="Título ou autor..."
                enterKeyHint="search"
                className="flex-1 min-w-0 bg-transparent text-[15px] text-gray-900 dark:text-white placeholder:text-gray-400 dark:placeholder:text-white/45 focus:outline-none select-text pr-2"
              />
              {queryInput && (
                <button
                  type="button"
                  onClick={() => {
                    setQueryInput('');
                    if (activeQuery) handleClearSearch();
                  }}
                  aria-label="Limpar busca"
                  className="p-1.5 mr-1 rounded-full text-gray-400 hover:text-gray-900 dark:hover:text-white transition"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
              <button
                type="submit"
                aria-label="Pesquisar"
                className="w-10 h-10 min-w-[40px] min-h-[40px] rounded-full text-white flex items-center justify-center shadow-md transition active:scale-95 flex-shrink-0"
                style={{ backgroundColor: pillAccent }}
              >
                <Search className="w-[18px] h-[18px]" strokeWidth={2.2} />
              </button>
            </div>
          </form>

          {/* Filter Pills — 4 evenly distributed compact glass pills matching reference */}
          {!activeQuery && !expandedGenre && (
            <div className="grid grid-cols-4 gap-2">
              {MODE_TABS.map((tab) => {
                const active = mode === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setMode(tab.id)}
                    className={`min-h-[36px] px-1.5 py-2 rounded-full text-[11.5px] sm:text-[12.5px] font-medium whitespace-nowrap truncate transition active:scale-95 border ${
                      active
                        ? 'text-white shadow-[0_0_16px_rgba(0,0,0,0.2)]'
                        : 'bg-black/[0.04] dark:bg-white/[0.05] border-black/[0.08] dark:border-white/[0.12] text-gray-600 dark:text-white/75 hover:text-gray-900 dark:hover:text-white'
                    }`}
                    style={
                      active
                        ? {
                            backgroundColor: `${pillAccent}28`,
                            borderColor: pillAccent,
                            boxShadow: `0 0 12px ${pillAccent}33, inset 0 1px 0 rgba(255,255,255,0.12)`,
                          }
                        : undefined
                    }
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* ---- SEARCH RESULTS VIEW ---- */}
        {activeQuery ? (
          <div className="px-4 md:px-6 flex flex-col gap-4">
            <div className="flex items-center justify-between gap-3 relative">
              <div className="flex items-center gap-2 min-w-0">
                <h2 className="font-display font-bold text-xl text-gray-900 dark:text-white">
                  Resultados
                </h2>
                {sourcesPending > 0 && (
                  <Loader2
                    className="w-4 h-4 animate-spin flex-shrink-0"
                    style={{ color: pillAccent }}
                  />
                )}
              </div>

              {/* Source Filter Button — ONLY shown in search results */}
              <div className="relative" onClick={(e) => e.stopPropagation()}>
                <button
                  type="button"
                  onClick={() => setShowSourceMenu((v) => !v)}
                  className="min-h-[38px] px-3.5 py-1.5 rounded-full bg-black/[0.06] dark:bg-white/[0.1] border border-black/[0.08] dark:border-white/15 text-xs font-semibold text-gray-900 dark:text-white flex items-center gap-1.5 transition active:scale-95"
                >
                  {selectedChannelId && channelPhotos[selectedChannelId] ? (
                    <img
                      src={channelPhotos[selectedChannelId]}
                      alt=""
                      className="w-4 h-4 rounded-full object-cover flex-shrink-0"
                    />
                  ) : selectedChannelId ? (
                    <Send className="w-3.5 h-3.5 text-sky-400 flex-shrink-0" />
                  ) : null}
                  <span className="truncate max-w-[140px]">{selectedSource}</span>
                  <ChevronDown
                    className={`w-3.5 h-3.5 transition-transform ${showSourceMenu ? 'rotate-180' : ''}`}
                  />
                </button>

                {showSourceMenu && (
                  <div className="absolute right-0 mt-2 w-60 max-h-80 overflow-y-auto native-scroll no-scrollbar rounded-2xl bg-white/95 dark:bg-[#14141c]/95 backdrop-blur-xl border border-black/10 dark:border-white/15 shadow-2xl z-40 py-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedSource('Todos');
                        setSelectedChannelId(null);
                        setChannelFilteredResults(null);
                        setShowSourceMenu(false);
                      }}
                      className={`w-full px-3.5 py-2.5 text-left text-xs flex items-center justify-between transition ${
                        selectedSource === 'Todos' && !selectedChannelId
                          ? 'font-bold text-gray-900 dark:text-white bg-black/[0.05] dark:bg-white/10'
                          : 'text-gray-700 dark:text-white/75 hover:bg-black/[0.04] dark:hover:bg-white/[0.06]'
                      }`}
                    >
                      <span className="truncate">Todos</span>
                      {selectedSource === 'Todos' && !selectedChannelId && (
                        <Check className="w-3.5 h-3.5 flex-shrink-0" style={{ color: pillAccent }} />
                      )}
                    </button>

                    {telegramChannels.length > 0 && (
                      <div className="my-1 border-y border-black/[0.06] dark:border-white/[0.08] py-1">
                        {telegramChannels.map((ch) => {
                          const active = selectedChannelId === ch.id;
                          const photoUrl = channelPhotos[ch.id];
                          return (
                            <button
                              key={ch.id}
                              type="button"
                              onClick={() => handleSelectTelegramChannel(ch)}
                              className={`w-full px-3.5 py-2 text-left text-xs flex items-center gap-2.5 transition ${
                                active
                                  ? 'font-bold text-gray-900 dark:text-white bg-black/[0.05] dark:bg-white/10'
                                  : 'text-gray-700 dark:text-white/75 hover:bg-black/[0.04] dark:hover:bg-white/[0.06]'
                              }`}
                            >
                              {photoUrl ? (
                                <img
                                  src={photoUrl}
                                  alt={ch.title}
                                  className="w-5 h-5 rounded-full object-cover flex-shrink-0 ring-1 ring-white/15"
                                />
                              ) : (
                                <span className="w-5 h-5 rounded-full bg-sky-500/20 text-sky-400 flex items-center justify-center flex-shrink-0">
                                  <Send className="w-2.5 h-2.5" />
                                </span>
                              )}
                              <span className="truncate flex-1">{ch.title}</span>
                              {active && (
                                <Check className="w-3.5 h-3.5 flex-shrink-0" style={{ color: pillAccent }} />
                              )}
                            </button>
                          );
                        })}
                      </div>
                    )}

                    {PUBLIC_SOURCES.filter((source) => {
                      if (source === 'Nossa Biblioteca') {
                        return !telegramChannels.some(
                          (ch) => isNossaBibliotecaLabel(ch.username) || isNossaBibliotecaLabel(ch.title)
                        );
                      }
                      return true;
                    }).map((source) => {
                      const active = !selectedChannelId && selectedSource === source;
                      return (
                        <button
                          key={source}
                          type="button"
                          onClick={() => {
                            setSelectedChannelId(null);
                            setChannelFilteredResults(null);
                            setSelectedSource(source);
                            setShowSourceMenu(false);
                          }}
                          className={`w-full px-3.5 py-2.5 text-left text-xs flex items-center justify-between transition ${
                            active
                              ? 'font-bold text-gray-900 dark:text-white bg-black/[0.05] dark:bg-white/10'
                              : 'text-gray-700 dark:text-white/75 hover:bg-black/[0.04] dark:hover:bg-white/[0.06]'
                          }`}
                        >
                          <span className="truncate">{source}</span>
                          {active && <Check className="w-3.5 h-3.5 flex-shrink-0" style={{ color: pillAccent }} />}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>

            {visibleSearchResults.length === 0 && (isSearching || sourcesPending > 0 || channelFilterLoading) ? (
              <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 gap-3.5 pt-1">
                {Array.from({ length: 9 }).map((_, i) => (
                  <div key={i} className="flex flex-col gap-2">
                    <div className="aspect-[2/3] rounded-2xl bg-black/[0.06] dark:bg-white/[0.06] animate-pulse" />
                    <div className="h-3 w-4/5 rounded bg-black/[0.06] dark:bg-white/[0.06] animate-pulse" />
                  </div>
                ))}
              </div>
            ) : visibleSearchResults.length === 0 ? (
              <div className="py-16 text-center text-sm text-gray-500 dark:text-white/50">
                Nenhum livro encontrado.
              </div>
            ) : (
              <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 gap-x-3.5 gap-y-5 pt-1">
                {visibleSearchResults.map((book, idx) => (
                  <button
                    key={`${book.source}-${book.id}`}
                    type="button"
                    onClick={() => setSelectedBook(book)}
                    className="flex flex-col text-left gap-2 active:scale-[0.97] transition-transform"
                  >
                    <DiscoverCover book={book} priority={idx < 9} className="w-full" />
                    <div className="min-w-0 px-0.5">
                      <p className="text-[12px] font-semibold text-gray-900 dark:text-white leading-tight line-clamp-2">
                        {book.title}
                      </p>
                      {book.author && (
                        <p className="text-[10.5px] text-gray-500 dark:text-white/50 truncate mt-0.5">
                          {book.author}
                        </p>
                      )}
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : expandedGenre ? (
          /* ---- EXPANDED GENRE GRID VIEW ---- */
          <div className="px-4 md:px-6 flex flex-col gap-4">
            <h2 className="font-display font-bold text-xl text-gray-900 dark:text-white">
              {expandedGenre.label}
            </h2>

            {expandedLoading && expandedBooks.length === 0 ? (
              <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 gap-3.5">
                {Array.from({ length: 9 }).map((_, i) => (
                  <div key={i} className="flex flex-col gap-2">
                    <div className="aspect-[2/3] rounded-2xl bg-black/[0.06] dark:bg-white/[0.06] animate-pulse" />
                    <div className="h-3 w-4/5 rounded bg-black/[0.06] dark:bg-white/[0.06] animate-pulse" />
                  </div>
                ))}
              </div>
            ) : (
              <>
                <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 gap-x-3.5 gap-y-5">
                  {expandedBooks.map((book, idx) => (
                    <button
                      key={`exp-${book.id}`}
                      type="button"
                      onClick={() => setSelectedBook(book)}
                      className="flex flex-col text-left gap-2 active:scale-[0.97] transition-transform"
                    >
                      <DiscoverCover book={book} priority={idx < 9} className="w-full" />
                      <div className="min-w-0 px-0.5">
                        <p className="text-[12px] font-semibold text-gray-900 dark:text-white leading-tight line-clamp-2">
                          {book.title}
                        </p>
                        {book.author && (
                          <p className="text-[10.5px] text-gray-500 dark:text-white/50 truncate mt-0.5">
                            {book.author}
                          </p>
                        )}
                      </div>
                    </button>
                  ))}
                </div>

                {expandedHasMore && (
                  <div className="flex justify-center pt-3">
                    <button
                      type="button"
                      disabled={expandedLoading}
                      onClick={handleLoadMoreExpanded}
                      className="min-h-[44px] px-6 py-2.5 rounded-full bg-black/[0.06] dark:bg-white/10 text-xs font-semibold text-gray-900 dark:text-white flex items-center gap-2 transition active:scale-95 disabled:opacity-60"
                    >
                      {expandedLoading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      <span>Carregar mais</span>
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        ) : (
          /* ---- DISCOVER CAROUSELS ---- */
          <div className="flex flex-col gap-5 pt-0.5">
            {orderedRows.map((row, idx) => (
              <GenreRow
                key={`${mode}-${row.slug}`}
                slug={row.slug}
                label={row.label}
                mode={mode}
                librarySignature={librarySignature}
                libraryPayload={libraryPayload}
                onSelectBook={setSelectedBook}
                onExpandGenre={handleExpandGenre}
                initiallyVisible={idx < 2}
              />
            ))}
          </div>
        )}
      </div>

      {/* Book Detail Sheet */}
      {selectedBook && (
        <BookDetailSheet
          book={selectedBook}
          accentColor={pillAccent}
          libraryBooks={libraryBooks}
          onClose={() => setSelectedBook(null)}
          onImportBook={onImportBook}
          onOpenBook={onOpenBook}
        />
      )}
    </div>
  );
}
