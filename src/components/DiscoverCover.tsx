import React, { useEffect, useMemo, useRef, useState } from 'react';
import { getApiUrl } from '../utils/ttsUtils';
import { fetchAuthedImageBlobUrl, getCachedAuthedBlobUrl } from '../utils/telegramClient';

export interface DiscoverBookItem {
  id: string;
  title: string;
  author: string;
  source: string;
  format: 'EPUB' | 'PDF' | 'EPUB, PDF';
  preferredExt: 'epub' | 'pdf';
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
  language: 'PT';
  isTelegramPriority?: boolean;
  channelId?: string;
  channelTitle?: string;
}

const COVER_PALETTES = [
  'from-[#2d1f47] via-[#1c1630] to-[#0f0c1a]',
  'from-[#1e293b] via-[#151c29] to-[#0b0f17]',
  'from-[#3b1d2e] via-[#261320] to-[#120a10]',
  'from-[#1a3330] via-[#122422] to-[#0a1413]',
  'from-[#3a2818] via-[#261a10] to-[#120c08]',
  'from-[#27204d] via-[#1a1536] to-[#0d0a1c]',
];

// Global cover cache so already-loaded or failed cover URLs don't flicker or re-request
const coverStateCache = new Map<string, 'loaded' | 'proxy' | 'failed'>();

function pickPalette(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  return COVER_PALETTES[Math.abs(hash) % COVER_PALETTES.length];
}

interface DiscoverCoverProps {
  book: Pick<DiscoverBookItem, 'id' | 'title' | 'author' | 'coverUrl'>;
  className?: string;
  size?: 'card' | 'detail';
  priority?: boolean;
}

const DiscoverCover = React.memo(function DiscoverCover({
  book,
  className = '',
  size = 'card',
  priority = false,
}: DiscoverCoverProps) {
  const rawUrl = book.coverUrl?.trim() || '';
  const isAuthedTelegramCover = rawUrl.startsWith('/api/telegram/cover/');
  const isLocalApiCover = rawUrl.startsWith('/api/') && !isAuthedTelegramCover;
  const resolvedDirectUrl = isLocalApiCover ? getApiUrl(rawUrl) : rawUrl;
  const [authedBlobUrl, setAuthedBlobUrl] = useState<string | null>(() =>
    isAuthedTelegramCover ? getCachedAuthedBlobUrl(rawUrl) : null
  );

  const initialMode = useMemo<'direct' | 'proxy' | 'failed' | 'none'>(() => {
    if (!rawUrl) return 'none';
    const cached = coverStateCache.get(rawUrl);
    if (cached === 'failed') return 'failed';
    if (cached === 'proxy' && !isLocalApiCover && !isAuthedTelegramCover) return 'proxy';
    return 'direct';
  }, [rawUrl, isLocalApiCover, isAuthedTelegramCover]);

  const [mode, setMode] = useState<'direct' | 'proxy' | 'failed' | 'none'>(initialMode);
  const [loaded, setLoaded] = useState<boolean>(() => {
    if (!rawUrl) return false;
    return coverStateCache.get(rawUrl) === 'loaded';
  });

  useEffect(() => {
    if (!isAuthedTelegramCover || !rawUrl) {
      setAuthedBlobUrl(null);
      return;
    }
    const cachedBlob = getCachedAuthedBlobUrl(rawUrl);
    if (cachedBlob) {
      setAuthedBlobUrl(cachedBlob);
      setMode('direct');
      return;
    }
    let cancelled = false;
    void fetchAuthedImageBlobUrl(rawUrl).then((url) => {
      if (cancelled) return;
      if (url) {
        setAuthedBlobUrl(url);
        setMode('direct');
      } else {
        coverStateCache.set(rawUrl, 'failed');
        setMode('failed');
        setLoaded(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [isAuthedTelegramCover, rawUrl]);

  useEffect(() => {
    if (!rawUrl) {
      setMode('none');
      setLoaded(false);
      return;
    }
    const cached = coverStateCache.get(rawUrl);
    if (cached === 'failed') {
      setMode('failed');
      setLoaded(false);
    } else if (cached === 'proxy' && !isLocalApiCover && !isAuthedTelegramCover) {
      setMode('proxy');
      setLoaded(false);
    } else if (cached === 'loaded') {
      setMode('direct');
      setLoaded(true);
    } else {
      setMode('direct');
      setLoaded(false);
    }
  }, [rawUrl, isLocalApiCover, isAuthedTelegramCover]);

  const activeSrc = useMemo(() => {
    if (isAuthedTelegramCover) return authedBlobUrl || '';
    if (mode === 'direct' && resolvedDirectUrl) return resolvedDirectUrl;
    if (mode === 'proxy' && rawUrl && !isLocalApiCover) {
      return getApiUrl(`/api/discover/cover?url=${encodeURIComponent(rawUrl)}`);
    }
    return '';
  }, [isAuthedTelegramCover, authedBlobUrl, mode, rawUrl, resolvedDirectUrl, isLocalApiCover]);

  const imgRef = useRef<HTMLImageElement | null>(null);
  const palette = useMemo(() => pickPalette(book.title || book.id), [book.title, book.id]);
  const showFallbackCover = mode === 'none' || mode === 'failed' || !activeSrc;

  // If the browser already holds the cover in cache, reveal it immediately
  useEffect(() => {
    const img = imgRef.current;
    if (img && activeSrc && img.complete && img.naturalWidth > 0) {
      if (rawUrl) {
        coverStateCache.set(rawUrl, mode === 'proxy' ? 'proxy' : 'loaded');
      }
      setLoaded(true);
    }
  }, [activeSrc, mode, rawUrl]);

  const handleLoad = () => {
    if (rawUrl) {
      coverStateCache.set(rawUrl, mode === 'proxy' ? 'proxy' : 'loaded');
    }
    setLoaded(true);
  };

  const handleError = () => {
    if (mode === 'direct' && rawUrl && !isLocalApiCover && !isAuthedTelegramCover) {
      coverStateCache.set(rawUrl, 'proxy');
      setMode('proxy');
      setLoaded(false);
    } else {
      if (rawUrl) coverStateCache.set(rawUrl, 'failed');
      setMode('failed');
      setLoaded(false);
    }
  };

  return (
    <div
      className={`relative aspect-[2/3] overflow-hidden rounded-2xl bg-gradient-to-br ${palette} shadow-[0_8px_24px_rgba(0,0,0,0.42)] ring-1 ring-white/10 select-none ${className}`}
    >
      {/* Clean typographic cover shown immediately while loading or when source has no cover */}
      <div
        className={`absolute inset-0 flex flex-col justify-between transition-opacity duration-150 ${
          size === 'detail' ? 'p-5' : 'p-3'
        } ${loaded && !showFallbackCover ? 'opacity-0 pointer-events-none' : 'opacity-100'}`}
      >
        <div className="w-6 h-[1.5px] rounded-full bg-white/30" />
        <div className="min-w-0 my-auto py-1">
          <p
            className={`font-display font-bold text-white/95 leading-[1.18] tracking-tight break-words ${
              size === 'detail' ? 'text-xl line-clamp-5' : 'text-[12.5px] line-clamp-4'
            }`}
          >
            {book.title}
          </p>
        </div>
        <div className="min-w-0">
          {book.author ? (
            <p
              className={`text-white/65 font-medium truncate ${
                size === 'detail' ? 'text-xs' : 'text-[10px]'
              }`}
            >
              {book.author}
            </p>
          ) : (
            <div className="w-8 h-[1px] bg-white/20" />
          )}
        </div>
      </div>

      {/* Real cover image */}
      {!showFallbackCover && (
        <img
          ref={imgRef}
          src={activeSrc}
          alt={book.title}
          loading={priority ? 'eager' : 'lazy'}
          fetchPriority={priority ? 'high' : 'auto'}
          decoding="async"
          referrerPolicy="no-referrer"
          onLoad={handleLoad}
          onError={handleError}
          className={`absolute inset-0 w-full h-full object-cover object-top transition-opacity duration-150 ${
            loaded ? 'opacity-100' : 'opacity-0'
          }`}
        />
      )}

      {/* Subtle glass edge sheen */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-gradient-to-tr from-black/15 via-transparent to-white/10"
      />
    </div>
  );
});

export default DiscoverCover;
