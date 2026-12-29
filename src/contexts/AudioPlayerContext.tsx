import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { AppSettings, Book } from '../types';
import {
  splitTextIntoChunks,
  createSilentWavBlobUrl,
  revokeSilentWavUrl,
  saveTtsPosition,
  loadTtsPosition,
  NeuralVoiceInfo,
  FALLBACK_NEURAL_VOICES,
  DEFAULT_BACKGROUND_VOICE_URI,
  TTS_VOICE_MIGRATION_KEY,
  normalizeToEdgeVoiceId,
  normalizeToEdgeVoiceUri,
  getEdgeVoiceLabel,
  applyPronunciationRulesToText,
  computePronunciationSignature,
  fetchTtsVoicesFromServer,
  fetchTtsAudioBlob,
  TTS_SPEED_KEY,
  TTS_PITCH_KEY,
  TTS_VOICE_URI_KEY,
  recordTtsStopLog,
} from '../utils/ttsUtils';
import {
  BookAudioStatusState,
  buildBookMetaId,
  buildChunkId,
  deleteAudioForBook,
  getAllBookAudioMetaForVoice,
  getAudioChunkBlob,
  getSavedChunkHashesForBookVoice,
  hashText,
  saveAudioChunkBlob,
  saveBookAudioMeta,
} from '../utils/audioCacheDb';

export interface BookAudioStatus {
  status: BookAudioStatusState;
  voiceId: string;
  totalChunks: number;
  savedChunks: number;
  progress: number;
  error?: string;
}

export interface AudioPlayerState {
  activeAudioBook: Book | null;
  isPlaying: boolean;
  isTtsConnecting: boolean;
  ttsErrorMessage: string | null;
  currentPage: number;
  currentSentenceIndex: number;
  highlightedPhraseIndex: number | null;
  progress: number;
  speechSpeed: number;
  speechPitch: number;
  selectedVoiceUri: string;
  neuralVoices: NeuralVoiceInfo[];
  sleepTimeLeft: number | null;
  selectedSleepDuration: number | null;
  bookAudioStatuses: Record<string, BookAudioStatus>;
}

export interface AudioPlayerActions {
  playBook: (book: Book, startPage?: number, startSentenceIndex?: number) => void;
  togglePlayPause: () => void;
  play: () => void;
  pause: () => void;
  stop: () => void;
  skipSentences: (delta: number) => void;
  seekToPage: (page: number, sentenceIndex?: number, keepPlayingState?: boolean) => void;
  setSpeed: (speed: number) => void;
  setPitch: (pitch: number) => void;
  setVoiceUri: (uri: string) => void;
  setSleepTimer: (minutes: number | null) => void;
  clearError: () => void;
  syncBookMeta: (bookId: string, title: string, author: string) => void;
  syncBookDeleted: (bookId: string) => void;
  syncSettings: (settings: AppSettings) => void;
  registerLibraryBooks: (books: Book[]) => void;
  speakBook: (bookId: string, voiceId?: string) => Promise<void>;
  retryBookAudio: (bookId: string) => void;
  registerPagePersistCallback: (
    cb: ((bookId: string, page: number, progress: number) => void) | null
  ) => void;
  isCurrentlyPlaying: () => boolean;
}

const AudioPlayerStateContext = createContext<AudioPlayerState | null>(null);
const AudioPlayerActionsContext = createContext<AudioPlayerActions | null>(null);

const MAX_CLIENT_AUDIO_CACHE = 48;
const GENERATION_CONCURRENCY = 1;
const GENERATION_PACING_MS = 350;
const GENERATION_RETRY_DELAYS_MS = [0, 1500, 3500];

interface ChunkTask {
  chapterIndex: number;
  sentenceIndex: number;
  processedText: string;
  textHash: string;
  chunkId: string;
}

function collectBookChunkTasks(
  book: Book,
  voiceId: string,
  pronunciations?: AppSettings['pronunciations']
): ChunkTask[] {
  const tasks: ChunkTask[] = [];
  const pages = Array.isArray(book.content) ? book.content : [];
  for (let p = 0; p < pages.length; p++) {
    const chapterIndex = p + 1;
    const rawPage = pages[p] || '';
    if (!rawPage.trim()) continue;
    const sentences = splitTextIntoChunks(rawPage, 200);
    for (let s = 0; s < sentences.length; s++) {
      const processedText = applyPronunciationRulesToText(sentences[s], pronunciations);
      if (!processedText.trim()) continue;
      tasks.push({
        chapterIndex,
        sentenceIndex: s,
        processedText,
        textHash: hashText(processedText),
        chunkId: buildChunkId(book.id, voiceId, chapterIndex, s),
      });
    }
  }
  return tasks;
}

function sleepWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function getIsOnline(): boolean {
  if (typeof navigator === 'undefined') return true;
  return navigator.onLine !== false;
}

export function AudioPlayerProvider({
  children,
  initialSettings,
}: {
  children: React.ReactNode;
  initialSettings?: AppSettings;
}) {
  const [activeAudioBook, setActiveAudioBook] = useState<Book | null>(null);
  const activeBookRef = useRef<Book | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const shouldBePlayingRef = useRef(false);

  const [isTtsConnecting, setIsTtsConnecting] = useState(false);
  const [ttsErrorMessage, setTtsErrorMessage] = useState<string | null>(null);

  const [currentPage, setCurrentPage] = useState(1);
  const currentPageRef = useRef(1);

  const [currentSentenceIndex, setCurrentSentenceIndex] = useState(0);
  const currentSentenceIndexRef = useRef(0);

  const [highlightedPhraseIndex, setHighlightedPhraseIndex] = useState<number | null>(null);

  const [speechSpeed, setSpeechSpeedState] = useState<number>(() => {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem(TTS_SPEED_KEY);
      if (saved) {
        const parsed = parseFloat(saved);
        if (Number.isFinite(parsed) && parsed > 0) return parsed;
      }
    }
    return initialSettings?.defaultSpeechSpeed ?? 1.0;
  });
  const speechSpeedRef = useRef(speechSpeed);

  const [speechPitch, setSpeechPitchState] = useState<number>(() => {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem(TTS_PITCH_KEY);
      if (saved) {
        const parsed = parseFloat(saved);
        if (Number.isFinite(parsed) && parsed > 0) return parsed;
      }
    }
    return initialSettings?.defaultSpeechPitch ?? 1.0;
  });
  const speechPitchRef = useRef(speechPitch);

  const speechVolumeRef = useRef(1.0);

  // Strictly default and normalize to the 3 fixed Microsoft Edge voices (default: Antônio)
  const [selectedVoiceUri, setSelectedVoiceUriState] = useState<string>(() => {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem(TTS_VOICE_URI_KEY);
      const migrated = localStorage.getItem(TTS_VOICE_MIGRATION_KEY);
      if (!migrated) {
        localStorage.setItem(TTS_VOICE_MIGRATION_KEY, '1');
        const nextUri = normalizeToEdgeVoiceUri(saved);
        localStorage.setItem(TTS_VOICE_URI_KEY, nextUri);
        return nextUri;
      }
      const normalized = normalizeToEdgeVoiceUri(saved);
      if (normalized !== saved) {
        localStorage.setItem(TTS_VOICE_URI_KEY, normalized);
      }
      return normalized;
    }
    return DEFAULT_BACKGROUND_VOICE_URI;
  });
  const selectedVoiceUriRef = useRef(selectedVoiceUri);

  const [neuralVoices, setNeuralVoices] = useState<NeuralVoiceInfo[]>(FALLBACK_NEURAL_VOICES);

  const [sleepTimeLeft, setSleepTimeLeft] = useState<number | null>(null);
  const [selectedSleepDuration, setSelectedSleepDuration] = useState<number | null>(null);

  const [bookAudioStatuses, setBookAudioStatuses] = useState<Record<string, BookAudioStatus>>({});
  const bookAudioStatusesRef = useRef<Record<string, BookAudioStatus>>({});
  bookAudioStatusesRef.current = bookAudioStatuses;

  // Library books registry & background generation queue refs
  const libraryBooksRef = useRef<Book[]>([]);
  const generationQueueRef = useRef<Array<{ bookId: string; voiceId: string }>>([]);
  const activeGenerationRef = useRef<{
    bookId: string;
    voiceId: string;
    controller: AbortController;
    promise: Promise<void>;
  } | null>(null);
  const isProcessingQueueRef = useRef(false);
  const lastPronunciationSigRef = useRef<string>(
    computePronunciationSignature(initialSettings?.pronunciations)
  );
  const bookPronunciationSigRef = useRef<Map<string, string>>(new Map());
  const statusFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingStatusUpdatesRef = useRef<Map<string, BookAudioStatus | null>>(new Map());

  // External settings & persistence callback refs
  const settingsRef = useRef<AppSettings | undefined>(initialSettings);
  const onPagePersistRef = useRef<((bookId: string, page: number, progress: number) => void) | null>(null);
  const lastPersistedPageRef = useRef<{ bookId: string; page: number } | null>(null);

  // Audio element & chunk cache refs
  const silentWavUrlRef = useRef<string>('');
  const [silentWavUrl, setSilentWavUrl] = useState<string>('');
  const ttsAudioRef = useRef<HTMLAudioElement | null>(null);
  const keepAliveAudioRef = useRef<HTMLAudioElement | null>(null);
  const isPlayingPlaceholderRef = useRef<boolean>(false);
  const isFetchingCurrentChunkRef = useRef<boolean>(false);
  const fetchStartedAtRef = useRef<number>(0);
  const isSwappingSrcRef = useRef<boolean>(false);
  const swapGuardTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastAudioCurrentTimeRef = useRef<number>(0);
  const lastAudioProgressAtRef = useRef<number>(0);
  const chunkStartedAtRef = useRef<number>(0);
  const chunkExpectedMsRef = useRef<number>(18000);
  const lastEndedGuardRef = useRef<string>('');
  const chunkRetryRef = useRef<{ key: string; attempts: number }>({ key: '', attempts: 0 });
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastPrefetchCheckKeyRef = useRef<string>('');
  const audioBlobCacheRef = useRef<Map<string, string>>(new Map());
  const audioInFlightRef = useRef<Map<string, Promise<string>>>(new Map());
  const neuralChunkPositionRef = useRef<{ page: number; index: number } | null>(null);
  const playbackSessionIdRef = useRef<number>(0);
  const isMountedRef = useRef<boolean>(true);
  const wakeLockRef = useRef<any>(null);

  // Sync refs
  activeBookRef.current = activeAudioBook;
  speechSpeedRef.current = speechSpeed;
  speechPitchRef.current = speechPitch;
  selectedVoiceUriRef.current = selectedVoiceUri;

  const progress = useMemo(() => {
    if (!activeAudioBook) return 0;
    return Math.round(((currentPage - 1) / (activeAudioBook.totalPages - 1 || 1)) * 100);
  }, [activeAudioBook, currentPage]);

  const flushPendingStatusUpdates = useCallback(() => {
    if (statusFlushTimerRef.current) {
      clearTimeout(statusFlushTimerRef.current);
      statusFlushTimerRef.current = null;
    }
    const pending = pendingStatusUpdatesRef.current;
    if (pending.size === 0 || !isMountedRef.current) return;
    const entries: Array<[string, BookAudioStatus | null]> = [];
    pending.forEach((status, bookId) => {
      entries.push([bookId, status]);
    });
    pending.clear();
    setBookAudioStatuses((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const [bookId, status] of entries) {
        if (status === null) {
          if (bookId in next) {
            delete next[bookId];
            changed = true;
          }
        } else {
          const cur = next[bookId];
          if (
            !cur ||
            cur.status !== status.status ||
            cur.voiceId !== status.voiceId ||
            cur.totalChunks !== status.totalChunks ||
            cur.savedChunks !== status.savedChunks ||
            cur.progress !== status.progress ||
            cur.error !== status.error
          ) {
            next[bookId] = status;
            changed = true;
          }
        }
      }
      return changed ? next : prev;
    });
  }, []);

  const scheduleBookStatusUpdate = useCallback(
    (bookId: string, status: BookAudioStatus | null, immediate = false) => {
      pendingStatusUpdatesRef.current.set(bookId, status);
      if (immediate) {
        flushPendingStatusUpdates();
        return;
      }
      if (!statusFlushTimerRef.current) {
        statusFlushTimerRef.current = setTimeout(flushPendingStatusUpdates, 220);
      }
    },
    [flushPendingStatusUpdates]
  );

  // Create & revoke silent WAV URL cleanly per mount (StrictMode-safe)
  useEffect(() => {
    isMountedRef.current = true;
    const wavUrl = createSilentWavBlobUrl(2);
    silentWavUrlRef.current = wavUrl;
    setSilentWavUrl(wavUrl);

    return () => {
      isMountedRef.current = false;
      shouldBePlayingRef.current = false;
      activeGenerationRef.current?.controller.abort();
      activeGenerationRef.current = null;
      generationQueueRef.current = [];
      if (statusFlushTimerRef.current) {
        clearTimeout(statusFlushTimerRef.current);
        statusFlushTimerRef.current = null;
      }
      revokeSilentWavUrl(wavUrl);
      if (silentWavUrlRef.current === wavUrl) {
        silentWavUrlRef.current = '';
      }
      audioBlobCacheRef.current.forEach((url) => {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // Ignore
        }
      });
      audioBlobCacheRef.current.clear();
      audioInFlightRef.current.clear();
      if (swapGuardTimerRef.current) {
        clearTimeout(swapGuardTimerRef.current);
      }
      if (retryTimerRef.current) {
        clearTimeout(retryTimerRef.current);
      }
    };
  }, []);

  // Load curated 3 Edge TTS voices from server (strictly Antônio, Francisca, Thalita)
  useEffect(() => {
    let active = true;
    fetchTtsVoicesFromServer().then((list) => {
      if (active && list.length > 0) {
        setNeuralVoices(list);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  // Wake lock while playing (release on pause)
  useEffect(() => {
    const requestWakeLock = async () => {
      if (typeof window !== 'undefined' && 'wakeLock' in navigator && isPlaying) {
        try {
          if (!wakeLockRef.current) {
            wakeLockRef.current = await (navigator.wakeLock as any).request('screen');
          }
        } catch {
          // Ignore wake lock rejection
        }
      }
    };

    const releaseWakeLock = async () => {
      if (wakeLockRef.current) {
        try {
          await wakeLockRef.current.release();
        } catch {
          // Ignore
        } finally {
          wakeLockRef.current = null;
        }
      }
    };

    if (isPlaying) {
      requestWakeLock();
    } else {
      releaseWakeLock();
    }

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible' && isPlaying) {
        requestWakeLock();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      releaseWakeLock();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [isPlaying]);

  const applyPronunciationRules = (text: string): string => {
    return applyPronunciationRulesToText(text, settingsRef.current?.pronunciations);
  };

  const notifyPageChangedIfNeeded = (book: Book, page: number) => {
    const last = lastPersistedPageRef.current;
    if (last && last.bookId === book.id && last.page === page) return;
    lastPersistedPageRef.current = { bookId: book.id, page };
    const calcProgress = Math.round(((page - 1) / (book.totalPages - 1 || 1)) * 100);
    onPagePersistRef.current?.(book.id, page, calcProgress);
  };

  // In-memory LRU cache keyed strictly by (bookId, voiceId, chapterIndex, sentenceIndex, textHash)
  const getChunkCacheKey = (
    bookId: string,
    voiceId: string,
    chapterIndex: number,
    sentenceIndex: number,
    textHash: string
  ) => `${bookId}|${voiceId}|${chapterIndex}|${sentenceIndex}|${textHash}`;

  const storeAudioBlobUrl = (key: string, url: string) => {
    const cache = audioBlobCacheRef.current;
    if (cache.has(key)) {
      cache.delete(key);
    } else if (cache.size >= MAX_CLIENT_AUDIO_CACHE) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey) {
        const oldestUrl = cache.get(oldestKey);
        cache.delete(oldestKey);
        if (oldestUrl && ttsAudioRef.current?.src !== oldestUrl) {
          try {
            URL.revokeObjectURL(oldestUrl);
          } catch {
            // Ignore
          }
        }
      }
    }
    cache.set(key, url);
  };

  const evictBookFromMemoryCache = (bookId: string) => {
    const prefix = `${bookId}|`;
    const cache = audioBlobCacheRef.current;
    const keysToDelete: string[] = [];
    cache.forEach((_url, key) => {
      if (key.startsWith(prefix)) keysToDelete.push(key);
    });
    for (const key of keysToDelete) {
      const url = cache.get(key);
      cache.delete(key);
      if (url && ttsAudioRef.current?.src !== url) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // Ignore
        }
      }
    }
  };

  const evictAudioBlobFromCache = (
    bookId: string,
    voiceId: string,
    chapterIndex: number,
    sentenceIndex: number,
    textHash: string
  ) => {
    const key = getChunkCacheKey(bookId, voiceId, chapterIndex, sentenceIndex, textHash);
    const existingUrl = audioBlobCacheRef.current.get(key);
    if (existingUrl) {
      audioBlobCacheRef.current.delete(key);
      if (ttsAudioRef.current?.src !== existingUrl) {
        try {
          URL.revokeObjectURL(existingUrl);
        } catch {
          // Ignore
        }
      }
    }
  };

  /**
   * Resolves MP3 Object URL for a specific sentence:
   * 1. In-memory LRU cache
   * 2. Persistent IndexedDB cache (works offline!)
   * 3. Server POST /api/tts (strictly requested Edge voice, saved to IndexedDB)
   */
  const getOrFetchChunkAudioUrl = (
    bookId: string,
    chapterIndex: number,
    sentenceIndex: number,
    rawText: string,
    voiceId: string,
    priority: 'live' | 'prefetch' = 'live'
  ): Promise<string> => {
    const safeVoiceId = normalizeToEdgeVoiceId(voiceId);
    const rawPitch = Number.isFinite(speechPitchRef.current) ? speechPitchRef.current : 1.0;
    const effectivePitch =
      safeVoiceId === 'pt-BR-AntonioNeural' ? 1.0 : Math.min(2.0, Math.max(0.5, rawPitch));
    const processed = applyPronunciationRules(rawText);
    const baseHash = hashText(processed);
    const textHash =
      Math.abs(effectivePitch - 1.0) >= 0.05
        ? `${baseHash}_p${Math.round(effectivePitch * 10)}`
        : baseHash;
    const key = getChunkCacheKey(bookId, safeVoiceId, chapterIndex, sentenceIndex, textHash);

    const cached = audioBlobCacheRef.current.get(key);
    if (cached) return Promise.resolve(cached);

    const inFlight = audioInFlightRef.current.get(key);
    if (inFlight) return inFlight;

    const promise = (async () => {
      try {
        // 1. Check IndexedDB offline cache first
        const storedBlob = await getAudioChunkBlob(
          bookId,
          safeVoiceId,
          chapterIndex,
          sentenceIndex,
          textHash
        );
        if (storedBlob) {
          const blobUrl = URL.createObjectURL(storedBlob);
          if (!isMountedRef.current) {
            try {
              URL.revokeObjectURL(blobUrl);
            } catch {
              // Ignore
            }
            return blobUrl;
          }
          storeAudioBlobUrl(key, blobUrl);
          return blobUrl;
        }

        // 2. If offline and not cached, fail honestly without substituting any voice
        if (!getIsOnline()) {
          throw new Error(
            `Áudio offline ainda não disponível para esta frase com ${getEdgeVoiceLabel(safeVoiceId)}.`
          );
        }

        // 3. Fetch real MP3 from /api/tts and persist in IndexedDB
        const blob = await fetchTtsAudioBlob(
          processed,
          safeVoiceId,
          effectivePitch,
          undefined,
          21000,
          1.0,
          priority
        );
        try {
          await saveAudioChunkBlob(bookId, safeVoiceId, chapterIndex, sentenceIndex, textHash, blob);
        } catch {
          // Non-fatal IndexedDB save error during live playback
        }

        const blobUrl = URL.createObjectURL(blob);
        if (!isMountedRef.current) {
          try {
            URL.revokeObjectURL(blobUrl);
          } catch {
            // Ignore
          }
          return blobUrl;
        }
        storeAudioBlobUrl(key, blobUrl);
        return blobUrl;
      } finally {
        audioInFlightRef.current.delete(key);
      }
    })();

    audioInFlightRef.current.set(key, promise);
    return promise;
  };

  const prefetchUpcomingChunks = (
    book: Book,
    startPage: number,
    startIndex: number,
    voiceId: string,
    count = 2
  ) => {
    let p = startPage;
    let idx = startIndex;
    let queued = 0;

    while (queued < count && p <= book.totalPages) {
      const pageChunks = splitTextIntoChunks(book.content[p - 1] || '', 200);
      if (idx < pageChunks.length) {
        const chunkText = pageChunks[idx];
        if (chunkText && chunkText.trim()) {
          getOrFetchChunkAudioUrl(book.id, p, idx, chunkText, voiceId, 'prefetch').catch(() => {});
          queued += 1;
        }
        idx += 1;
      } else {
        p += 1;
        idx = 0;
      }
    }
  };

  /**
   * Generates & stores complete MP3 audio in IndexedDB for all chapters and sentences
   * of a library book using strictly the requested Microsoft Edge TTS voice.
   */
  const runSpeakBookInternal = useCallback(
    async (bookId: string, requestedVoiceId?: string): Promise<void> => {
      const voiceId = normalizeToEdgeVoiceId(requestedVoiceId || selectedVoiceUriRef.current);
      const voiceLabel = getEdgeVoiceLabel(voiceId);
      const book = libraryBooksRef.current.find((b) => b.id === bookId);

      // Never generate audio for non-library books or books still being translated
      if (!book || book.isTranslating) {
        return;
      }

      // If exact same (bookId, voiceId) is already running, reuse it
      const existing = activeGenerationRef.current;
      if (existing && existing.bookId === bookId && existing.voiceId === voiceId) {
        return existing.promise;
      }

      // Abort any different running job before starting this one (keeps already-saved cache!)
      if (existing) {
        existing.controller.abort();
      }

      const controller = new AbortController();
      const { signal } = controller;

      const promise = (async () => {
        const pronunciationSig = computePronunciationSignature(settingsRef.current?.pronunciations);
        const tasks = collectBookChunkTasks(book, voiceId, settingsRef.current?.pronunciations);
        const totalChunks = tasks.length;

        if (totalChunks === 0) {
          scheduleBookStatusUpdate(
            bookId,
            {
              status: 'idle',
              voiceId,
              totalChunks: 0,
              savedChunks: 0,
              progress: 0,
            },
            true
          );
          return;
        }

        const savedMap = await getSavedChunkHashesForBookVoice(bookId, voiceId);
        if (signal.aborted || !isMountedRef.current) return;

        const pending: ChunkTask[] = [];
        let savedCount = 0;
        for (const task of tasks) {
          if (savedMap.get(task.chunkId) === task.textHash) {
            savedCount += 1;
          } else {
            pending.push(task);
          }
        }

        // Everything across all chapters is genuinely cached with matching text hashes!
        if (pending.length === 0) {
          bookPronunciationSigRef.current.set(buildBookMetaId(bookId, voiceId), pronunciationSig);
          const readyMeta = {
            id: buildBookMetaId(bookId, voiceId),
            bookId,
            voiceId,
            totalChunks,
            savedChunks: savedCount,
            status: 'ready' as const,
            updatedAt: Date.now(),
            pronunciationSig,
          };
          await saveBookAudioMeta(readyMeta);
          if (!signal.aborted && normalizeToEdgeVoiceId(selectedVoiceUriRef.current) === voiceId) {
            scheduleBookStatusUpdate(
              bookId,
              {
                status: 'ready',
                voiceId,
                totalChunks,
                savedChunks: savedCount,
                progress: 100,
              },
              true
            );
          }
          return;
        }

        // Cannot fetch missing chunks while offline
        if (!getIsOnline()) {
          const pct = Math.min(99, Math.round((savedCount / totalChunks) * 100));
          const errText = `Sem conexão para gerar o áudio com ${voiceLabel}.`;
          await saveBookAudioMeta({
            id: buildBookMetaId(bookId, voiceId),
            bookId,
            voiceId,
            totalChunks,
            savedChunks: savedCount,
            status: 'error',
            error: errText,
            updatedAt: Date.now(),
            pronunciationSig,
          });
          if (!signal.aborted && normalizeToEdgeVoiceId(selectedVoiceUriRef.current) === voiceId) {
            scheduleBookStatusUpdate(
              bookId,
              {
                status: 'error',
                voiceId,
                totalChunks,
                savedChunks: savedCount,
                progress: pct,
                error: errText,
              },
              true
            );
          }
          return;
        }

        const initialPct = Math.min(99, Math.round((savedCount / totalChunks) * 100));
        await saveBookAudioMeta({
          id: buildBookMetaId(bookId, voiceId),
          bookId,
          voiceId,
          totalChunks,
          savedChunks: savedCount,
          status: 'generating',
          updatedAt: Date.now(),
          pronunciationSig,
        });
        if (normalizeToEdgeVoiceId(selectedVoiceUriRef.current) === voiceId) {
          scheduleBookStatusUpdate(
            bookId,
            {
              status: 'generating',
              voiceId,
              totalChunks,
              savedChunks: savedCount,
              progress: initialPct,
            },
            true
          );
        }

        let cursor = 0;
        let failedCount = 0;
        let lastErrorMessage = '';
        let abortedForOffline = false;

        const worker = async () => {
          while (!signal.aborted && isMountedRef.current) {
            const idx = cursor;
            if (idx >= pending.length) return;
            cursor += 1;
            const task = pending[idx];

            // Yield to live playback fetch so the user never waits behind background caching
            while (
              isFetchingCurrentChunkRef.current &&
              !signal.aborted &&
              isMountedRef.current
            ) {
              await sleepWithAbort(400, signal);
            }
            if (signal.aborted || !isMountedRef.current) return;

            // Skip if another flow (e.g. live playback) already saved this exact chunk
            const existingBlob = await getAudioChunkBlob(
              bookId,
              voiceId,
              task.chapterIndex,
              task.sentenceIndex,
              task.textHash
            );
            if (existingBlob) {
              savedCount += 1;
              if (normalizeToEdgeVoiceId(selectedVoiceUriRef.current) === voiceId) {
                scheduleBookStatusUpdate(bookId, {
                  status: 'generating',
                  voiceId,
                  totalChunks,
                  savedChunks: savedCount,
                  progress: Math.min(99, Math.round((savedCount / totalChunks) * 100)),
                });
              }
              continue;
            }

            if (GENERATION_PACING_MS > 0) {
              await sleepWithAbort(GENERATION_PACING_MS, signal);
            }

            let succeeded = false;
            for (let attempt = 0; attempt < GENERATION_RETRY_DELAYS_MS.length; attempt++) {
              if (signal.aborted || !isMountedRef.current) return;
              if (!getIsOnline()) {
                abortedForOffline = true;
                lastErrorMessage = `Sem conexão durante a geração com ${voiceLabel}.`;
                return;
              }
              try {
                if (GENERATION_RETRY_DELAYS_MS[attempt] > 0) {
                  await sleepWithAbort(GENERATION_RETRY_DELAYS_MS[attempt], signal);
                }
                const blob = await fetchTtsAudioBlob(
                  task.processedText,
                  voiceId,
                  1.0,
                  signal,
                  22000,
                  1.0,
                  'prefetch'
                );
                if (signal.aborted || !isMountedRef.current) return;
                await saveAudioChunkBlob(
                  bookId,
                  voiceId,
                  task.chapterIndex,
                  task.sentenceIndex,
                  task.textHash,
                  blob
                );
                succeeded = true;
                savedCount += 1;
                if (normalizeToEdgeVoiceId(selectedVoiceUriRef.current) === voiceId) {
                  scheduleBookStatusUpdate(bookId, {
                    status: 'generating',
                    voiceId,
                    totalChunks,
                    savedChunks: savedCount,
                    progress: Math.min(99, Math.round((savedCount / totalChunks) * 100)),
                  });
                }
                break;
              } catch (err: any) {
                if (signal.aborted || err?.name === 'AbortError') return;
                lastErrorMessage =
                  typeof err?.message === 'string' && err.message.trim()
                    ? err.message
                    : `Falha ao gerar áudio com ${voiceLabel}.`;
              }
            }

            if (!succeeded && !signal.aborted) {
              failedCount += 1;
            }
          }
        };

        const workers: Promise<void>[] = [];
        const workerCount = Math.min(GENERATION_CONCURRENCY, pending.length);
        for (let i = 0; i < workerCount; i++) {
          workers.push(worker());
        }
        await Promise.all(workers);

        if (signal.aborted || !isMountedRef.current) return;

        // Verify book was not deleted mid-generation
        if (!libraryBooksRef.current.some((b) => b.id === bookId)) return;

        if (failedCount === 0 && !abortedForOffline && savedCount >= totalChunks) {
          bookPronunciationSigRef.current.set(buildBookMetaId(bookId, voiceId), pronunciationSig);
          await saveBookAudioMeta({
            id: buildBookMetaId(bookId, voiceId),
            bookId,
            voiceId,
            totalChunks,
            savedChunks: savedCount,
            status: 'ready',
            updatedAt: Date.now(),
            pronunciationSig,
          });
          if (normalizeToEdgeVoiceId(selectedVoiceUriRef.current) === voiceId) {
            scheduleBookStatusUpdate(
              bookId,
              {
                status: 'ready',
                voiceId,
                totalChunks,
                savedChunks: savedCount,
                progress: 100,
              },
              true
            );
          }
        } else {
          const finalError = abortedForOffline
            ? lastErrorMessage || `Sem conexão durante a geração com ${voiceLabel}.`
            : lastErrorMessage ||
              `Falha ao gerar ${failedCount} trecho(s) com ${voiceLabel}. Tente novamente.`;
          const pct = Math.min(99, Math.round((savedCount / totalChunks) * 100));
          await saveBookAudioMeta({
            id: buildBookMetaId(bookId, voiceId),
            bookId,
            voiceId,
            totalChunks,
            savedChunks: savedCount,
            status: 'error',
            error: finalError,
            updatedAt: Date.now(),
            pronunciationSig,
          });
          if (normalizeToEdgeVoiceId(selectedVoiceUriRef.current) === voiceId) {
            scheduleBookStatusUpdate(
              bookId,
              {
                status: 'error',
                voiceId,
                totalChunks,
                savedChunks: savedCount,
                progress: pct,
                error: finalError,
              },
              true
            );
          }
        }
      })();

      activeGenerationRef.current = { bookId, voiceId, controller, promise };
      try {
        await promise;
      } finally {
        if (activeGenerationRef.current?.controller === controller) {
          activeGenerationRef.current = null;
        }
      }
    },
    [scheduleBookStatusUpdate]
  );

  const drainGenerationQueue = useCallback(async () => {
    if (isProcessingQueueRef.current || !isMountedRef.current) return;
    isProcessingQueueRef.current = true;
    try {
      while (generationQueueRef.current.length > 0 && isMountedRef.current) {
        const next = generationQueueRef.current.shift();
        if (!next) continue;
        // Skip stale queued jobs if user switched voice
        if (next.voiceId !== normalizeToEdgeVoiceId(selectedVoiceUriRef.current)) {
          continue;
        }
        const book = libraryBooksRef.current.find((b) => b.id === next.bookId);
        if (!book || book.isTranslating) continue;
        await runSpeakBookInternal(next.bookId, next.voiceId);
      }
    } finally {
      isProcessingQueueRef.current = false;
    }
  }, [runSpeakBookInternal]);

  const enqueueBookGeneration = useCallback(
    (bookId: string, voiceId?: string, prioritize = false) => {
      const targetVoiceId = normalizeToEdgeVoiceId(voiceId || selectedVoiceUriRef.current);
      const active = activeGenerationRef.current;
      if (active && active.bookId === bookId && active.voiceId === targetVoiceId) {
        return;
      }
      const alreadyQueued = generationQueueRef.current.some(
        (item) => item.bookId === bookId && item.voiceId === targetVoiceId
      );
      if (alreadyQueued) {
        if (prioritize) {
          generationQueueRef.current = [
            { bookId, voiceId: targetVoiceId },
            ...generationQueueRef.current.filter(
              (item) => !(item.bookId === bookId && item.voiceId === targetVoiceId)
            ),
          ];
        }
        return;
      }
      if (prioritize) {
        generationQueueRef.current.unshift({ bookId, voiceId: targetVoiceId });
      } else {
        generationQueueRef.current.push({ bookId, voiceId: targetVoiceId });
      }
      void drainGenerationQueue();
    },
    [drainGenerationQueue]
  );

  const syncLibraryStatusesAndQueue = useCallback(
    async (books: Book[], voiceId: string, forceRecheck = false) => {
      const safeVoiceId = normalizeToEdgeVoiceId(voiceId);
      const pronunciationSig = computePronunciationSignature(settingsRef.current?.pronunciations);

      // Clean out statuses for deleted/non-library books
      const bookIdSet = new Set(books.map((b) => b.id));
      for (const existingId of Object.keys(bookAudioStatusesRef.current)) {
        if (!bookIdSet.has(existingId)) {
          scheduleBookStatusUpdate(existingId, null);
        }
      }

      const storedMetas = await getAllBookAudioMetaForVoice(safeVoiceId);
      if (!isMountedRef.current || normalizeToEdgeVoiceId(selectedVoiceUriRef.current) !== safeVoiceId) {
        return;
      }
      const metaByBookId = new Map<string, (typeof storedMetas)[number]>();
      for (const meta of storedMetas) {
        metaByBookId.set(meta.bookId, meta);
        bookPronunciationSigRef.current.set(meta.id, meta.pronunciationSig);
      }

      for (const book of books) {
        if (book.isTranslating) {
          continue;
        }
        const meta = metaByBookId.get(book.id);
        const totalEst = collectBookChunkTasks(book, safeVoiceId, settingsRef.current?.pronunciations).length;
        if (totalEst === 0) {
          scheduleBookStatusUpdate(book.id, {
            status: 'idle',
            voiceId: safeVoiceId,
            totalChunks: 0,
            savedChunks: 0,
            progress: 0,
          });
          continue;
        }

        const isVerifiedReady =
          meta &&
          meta.status === 'ready' &&
          meta.totalChunks === totalEst &&
          meta.savedChunks >= totalEst &&
          meta.pronunciationSig === pronunciationSig &&
          !forceRecheck;

        if (isVerifiedReady) {
          scheduleBookStatusUpdate(book.id, {
            status: 'ready',
            voiceId: safeVoiceId,
            totalChunks: meta.totalChunks,
            savedChunks: meta.savedChunks,
            progress: 100,
          });
        } else {
          if (meta && meta.savedChunks > 0 && meta.totalChunks === totalEst) {
            scheduleBookStatusUpdate(book.id, {
              status: meta.status === 'error' ? 'error' : 'generating',
              voiceId: safeVoiceId,
              totalChunks: totalEst,
              savedChunks: Math.min(meta.savedChunks, totalEst),
              progress: Math.min(99, Math.round((meta.savedChunks / totalEst) * 100)),
              error: meta.status === 'error' ? meta.error : undefined,
            });
          }
        }
      }
      flushPendingStatusUpdates();
    },
    [enqueueBookGeneration, flushPendingStatusUpdates, scheduleBookStatusUpdate]
  );

  const handleRegisterLibraryBooks = useCallback(
    (books: Book[]) => {
      libraryBooksRef.current = books;
      const currentVoiceId = normalizeToEdgeVoiceId(selectedVoiceUriRef.current);
      void syncLibraryStatusesAndQueue(books, currentVoiceId, false);
    },
    [syncLibraryStatusesAndQueue]
  );

  const handleSpeakBook = useCallback(
    async (bookId: string, voiceId?: string): Promise<void> => {
      const targetVoiceId = normalizeToEdgeVoiceId(voiceId || selectedVoiceUriRef.current);
      await runSpeakBookInternal(bookId, targetVoiceId);
    },
    [runSpeakBookInternal]
  );

  const handleRetryBookAudio = useCallback(
    (bookId: string) => {
      const targetVoiceId = normalizeToEdgeVoiceId(selectedVoiceUriRef.current);
      enqueueBookGeneration(bookId, targetVoiceId, true);
    },
    [enqueueBookGeneration]
  );

  const startSilentAudioKeepAlive = () => {
    try {
      const keepAlive = keepAliveAudioRef.current;
      const wavUrl = silentWavUrlRef.current;
      if (!keepAlive || !wavUrl) return;
      if (keepAlive.src !== wavUrl) {
        keepAlive.loop = true;
        keepAlive.src = wavUrl;
      }
      keepAlive.loop = true;
      keepAlive.defaultPlaybackRate = 1.0;
      keepAlive.playbackRate = 1.0;
      keepAlive.volume = 1.0;
      if (keepAlive.paused) {
        const playPromise = keepAlive.play();
        if (playPromise && typeof playPromise.catch === 'function') {
          playPromise.catch(() => {
            // Keep-alive may briefly fail if interrupted by iOS system alert
          });
        }
      }
    } catch {
      // Ignore keep-alive startup errors
    }
  };

  const stopSilentAudioKeepAlive = () => {
    try {
      const keepAlive = keepAliveAudioRef.current;
      if (keepAlive) {
        keepAlive.loop = false;
        if (!keepAlive.paused) {
          keepAlive.pause();
        }
      }
    } catch {
      // Ignore
    }
  };

  const stopTtsAudioElement = () => {
    try {
      isSwappingSrcRef.current = true;
      if (swapGuardTimerRef.current) {
        clearTimeout(swapGuardTimerRef.current);
        swapGuardTimerRef.current = null;
      }
      if (retryTimerRef.current) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
      const audio = ttsAudioRef.current;
      if (audio) {
        audio.loop = false;
        if (!audio.paused) {
          audio.pause();
        }
      }
      stopSilentAudioKeepAlive();
      isPlayingPlaceholderRef.current = false;
      isFetchingCurrentChunkRef.current = false;
      fetchStartedAtRef.current = 0;
      swapGuardTimerRef.current = setTimeout(() => {
        isSwappingSrcRef.current = false;
        swapGuardTimerRef.current = null;
      }, 250);
    } catch (err) {
      isSwappingSrcRef.current = false;
      console.warn('[Audio TTS] failed to pause:', err);
    }
  };

  const failPlaybackWithVoiceError = (voiceId: string, reason: string) => {
    const voiceLabel = getEdgeVoiceLabel(voiceId);
    const cleanReason =
      reason && !/^fetch_failed$/i.test(reason)
        ? reason
        : `Não foi possível reproduzir o áudio com ${voiceLabel}. Verifique sua conexão e tente novamente.`;
    setTtsErrorMessage(cleanReason);
    shouldBePlayingRef.current = false;
    setIsPlaying(false);
    setIsTtsConnecting(false);
    stopTtsAudioElement();
    if ('mediaSession' in navigator) {
      navigator.mediaSession.playbackState = 'paused';
    }
  };

  const speakCurrentSentence = (
    page: number,
    index: number,
    overrideVoiceUri?: string,
    _interrupt = true
  ) => {
    if (typeof window === 'undefined') return;
    const book = activeBookRef.current;
    if (!book) return;

    const sessionId = ++playbackSessionIdRef.current;
    if (retryTimerRef.current) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }

    const rawText = book.content[page - 1];
    if (!rawText) {
      shouldBePlayingRef.current = false;
      setIsPlaying(false);
      setIsTtsConnecting(false);
      stopTtsAudioElement();
      return;
    }

    const pageSentences = splitTextIntoChunks(rawText, 200);
    const sentenceToRead = pageSentences[index];

    if (!sentenceToRead || !sentenceToRead.trim()) {
      if (page < book.totalPages) {
        const nextPage = page + 1;
        currentPageRef.current = nextPage;
        currentSentenceIndexRef.current = 0;
        setCurrentPage(nextPage);
        setCurrentSentenceIndex(0);
        saveTtsPosition(book.id, nextPage, 0);
        notifyPageChangedIfNeeded(book, nextPage);
        speakCurrentSentence(nextPage, 0, overrideVoiceUri, false);
      } else {
        shouldBePlayingRef.current = false;
        setIsPlaying(false);
        setIsTtsConnecting(false);
        setHighlightedPhraseIndex(null);
        stopTtsAudioElement();
        if ('mediaSession' in navigator) {
          navigator.mediaSession.playbackState = 'paused';
        }
      }
      return;
    }

    // Persist exact sentence position and update highlight state
    const pageChanged = currentPageRef.current !== page;
    currentPageRef.current = page;
    currentSentenceIndexRef.current = index;
    neuralChunkPositionRef.current = { page, index };
    if (pageChanged) {
      setCurrentPage(page);
      notifyPageChangedIfNeeded(book, page);
    }
    setCurrentSentenceIndex(index);
    setHighlightedPhraseIndex(index);
    saveTtsPosition(book.id, page, index);

    const activeUri = normalizeToEdgeVoiceUri(
      overrideVoiceUri !== undefined ? overrideVoiceUri : selectedVoiceUriRef.current
    );
    const voiceId = normalizeToEdgeVoiceId(activeUri);
    const rawPitch = Number.isFinite(speechPitchRef.current) ? speechPitchRef.current : 1.0;
    const effectivePitch =
      voiceId === 'pt-BR-AntonioNeural' ? 1.0 : Math.min(2.0, Math.max(0.5, rawPitch));
    const processedSentence = applyPronunciationRules(sentenceToRead);
    const baseHash = hashText(processedSentence);
    const textHash =
      Math.abs(effectivePitch - 1.0) >= 0.05
        ? `${baseHash}_p${Math.round(effectivePitch * 10)}`
        : baseHash;
    const rate = speechSpeedRef.current;

    const chunkUniqueKey = `${book.id}:${voiceId}:${page}:${index}`;
    const estimatedChunkMs = Math.max(
      9000,
      Math.ceil((processedSentence.length / Math.max(0.5, rate)) * 125) + 5500
    );
    chunkStartedAtRef.current = Date.now();
    chunkExpectedMsRef.current = estimatedChunkMs;
    lastAudioProgressAtRef.current = Date.now();
    lastAudioCurrentTimeRef.current = 0;
    lastPrefetchCheckKeyRef.current = '';

    const audio = ttsAudioRef.current;
    if (!audio) return;

    startSilentAudioKeepAlive();

    const playRealMp3Url = (blobUrl: string) => {
      if (playbackSessionIdRef.current !== sessionId || !shouldBePlayingRef.current) return;
      isFetchingCurrentChunkRef.current = false;
      fetchStartedAtRef.current = 0;
      isPlayingPlaceholderRef.current = false;
      setIsTtsConnecting(false);
      setTtsErrorMessage(null);

      isSwappingSrcRef.current = true;
      if (swapGuardTimerRef.current) {
        clearTimeout(swapGuardTimerRef.current);
      }

      audio.loop = false;
      audio.src = blobUrl;
      try {
        audio.load();
      } catch {
        // Ignore load errors
      }
      audio.defaultPlaybackRate = speechSpeedRef.current;
      audio.playbackRate = speechSpeedRef.current;
      audio.volume = speechVolumeRef.current;

      const now = Date.now();
      chunkStartedAtRef.current = now;
      lastAudioProgressAtRef.current = now;
      lastAudioCurrentTimeRef.current = 0;
      chunkExpectedMsRef.current = estimatedChunkMs;

      if ('mediaSession' in navigator) {
        navigator.mediaSession.playbackState = 'playing';
      }

      const p = audio.play();
      swapGuardTimerRef.current = setTimeout(() => {
        isSwappingSrcRef.current = false;
        swapGuardTimerRef.current = null;
      }, 350);

      if (p && typeof p.then === 'function') {
        p.then(() => {
          if (playbackSessionIdRef.current !== sessionId) return;
          isSwappingSrcRef.current = false;
          chunkRetryRef.current = { key: '', attempts: 0 };
          lastAudioProgressAtRef.current = Date.now();
        }).catch((err) => {
          isSwappingSrcRef.current = false;
          if (playbackSessionIdRef.current !== sessionId || !shouldBePlayingRef.current) return;
          const errName = (err as Error)?.name || '';
          if (errName === 'AbortError') return;
          recordTtsStopLog({
            event: 'error',
            reason: `play_rejected:${errName || (err as Error)?.message || 'unknown'}`,
            bookId: book.id,
            page,
            sentenceIndex: index,
          });
          const msg =
            errName === 'NotAllowedError'
              ? `O navegador bloqueou o início automático do áudio com ${getEdgeVoiceLabel(voiceId)}. Toque em reproduzir novamente.`
              : `Não foi possível reproduzir o áudio com ${getEdgeVoiceLabel(voiceId)}. Toque em reproduzir para tentar novamente.`;
          failPlaybackWithVoiceError(voiceId, msg);
        });
      }

      prefetchUpcomingChunks(book, page, index + 1, voiceId, 2);
    };

    const cacheKey = getChunkCacheKey(book.id, voiceId, page, index, textHash);
    const cachedUrl = audioBlobCacheRef.current.get(cacheKey);
    if (cachedUrl) {
      playRealMp3Url(cachedUrl);
      return;
    }

    isFetchingCurrentChunkRef.current = true;
    fetchStartedAtRef.current = Date.now();
    setIsTtsConnecting(true);
    startSilentAudioKeepAlive();

    // Prime the main TTS <audio> element synchronously inside the user gesture
    // so iOS Safari/WKWebView allows async play() when the fetched MP3 arrives.
    if (_interrupt && silentWavUrlRef.current && audio.paused) {
      try {
        isSwappingSrcRef.current = true;
        isPlayingPlaceholderRef.current = true;
        audio.loop = true;
        audio.src = silentWavUrlRef.current;
        const unlockPromise = audio.play();
        if (unlockPromise && typeof unlockPromise.catch === 'function') {
          unlockPromise.catch(() => {});
        }
        setTimeout(() => {
          if (isPlayingPlaceholderRef.current) {
            isSwappingSrcRef.current = false;
          }
        }, 250);
      } catch {
        // Ignore unlock errors
      }
    }

    getOrFetchChunkAudioUrl(book.id, page, index, sentenceToRead, voiceId, 'live')
      .then((blobUrl) => {
        if (playbackSessionIdRef.current !== sessionId || !shouldBePlayingRef.current) return;
        playRealMp3Url(blobUrl);
      })
      .catch((err) => {
        if (playbackSessionIdRef.current !== sessionId || !shouldBePlayingRef.current) return;
        isFetchingCurrentChunkRef.current = false;
        fetchStartedAtRef.current = 0;

        const errMsg = (err as Error)?.message || '';
        const isOfflineMiss = !getIsOnline() || /offline/i.test(errMsg);

        if (!isOfflineMiss) {
          if (chunkRetryRef.current.key !== chunkUniqueKey) {
            chunkRetryRef.current = { key: chunkUniqueKey, attempts: 0 };
          }
          if (chunkRetryRef.current.attempts < 1) {
            chunkRetryRef.current.attempts += 1;
            evictAudioBlobFromCache(book.id, voiceId, page, index, textHash);
            recordTtsStopLog({
              event: 'retry',
              reason: `fetch_retry:${errMsg}`,
              bookId: book.id,
              page,
              sentenceIndex: index,
            });
            setIsTtsConnecting(true);
            retryTimerRef.current = setTimeout(() => {
              retryTimerRef.current = null;
              if (playbackSessionIdRef.current !== sessionId || !shouldBePlayingRef.current) return;
              speakCurrentSentenceRef.current(page, index, overrideVoiceUri, false);
            }, 600);
            return;
          }
        }

        recordTtsStopLog({
          event: 'error',
          reason: `fetch_failed:${errMsg}`,
          bookId: book.id,
          page,
          sentenceIndex: index,
        });
        // STRICTLY no speechSynthesis fallback and no voice substitution!
        failPlaybackWithVoiceError(
          voiceId,
          errMsg ||
            `Não foi possível gerar o áudio com ${getEdgeVoiceLabel(voiceId)}. Toque para tentar novamente.`
        );
      });
  };

  const handleAudioEnded = (source = 'onEnded') => {
    if (isPlayingPlaceholderRef.current) return;
    if (!shouldBePlayingRef.current) return;

    const book = activeBookRef.current;
    if (!book) return;

    const pos = neuralChunkPositionRef.current || {
      page: currentPageRef.current,
      index: currentSentenceIndexRef.current,
    };

    const guardKey = `${book.id}:${pos.page}:${pos.index}`;
    if (lastEndedGuardRef.current === guardKey) {
      return;
    }
    lastEndedGuardRef.current = guardKey;
    chunkRetryRef.current = { key: '', attempts: 0 };

    if (source !== 'onEnded') {
      recordTtsStopLog({
        event: 'ended_missed',
        reason: source,
        bookId: book.id,
        page: pos.page,
        sentenceIndex: pos.index,
      });
    }

    const pageChunks = splitTextIntoChunks(book.content[pos.page - 1] || '', 200);

    if (pos.index + 1 < pageChunks.length) {
      const nextIdx = pos.index + 1;
      currentSentenceIndexRef.current = nextIdx;
      setCurrentSentenceIndex(nextIdx);
      saveTtsPosition(book.id, pos.page, nextIdx);
      speakCurrentSentenceRef.current(pos.page, nextIdx, undefined, false);
    } else if (pos.page < book.totalPages) {
      const nextPage = pos.page + 1;
      currentPageRef.current = nextPage;
      currentSentenceIndexRef.current = 0;
      setCurrentPage(nextPage);
      setCurrentSentenceIndex(0);
      saveTtsPosition(book.id, nextPage, 0);
      notifyPageChangedIfNeeded(book, nextPage);
      speakCurrentSentenceRef.current(nextPage, 0, undefined, false);
    } else {
      recordTtsStopLog({
        event: 'stop',
        reason: 'Fim do livro',
        bookId: book.id,
        page: pos.page,
        sentenceIndex: pos.index,
      });
      shouldBePlayingRef.current = false;
      setIsPlaying(false);
      setHighlightedPhraseIndex(null);
      stopTtsAudioElement();
      if ('mediaSession' in navigator) {
        navigator.mediaSession.playbackState = 'paused';
      }
    }
  };

  const handlePlay = useCallback(() => {
    if (!activeBookRef.current) return;
    setTtsErrorMessage(null);
    lastEndedGuardRef.current = '';
    chunkRetryRef.current = { key: '', attempts: 0 };
    shouldBePlayingRef.current = true;
    setIsPlaying(true);
    if ('mediaSession' in navigator) {
      navigator.mediaSession.playbackState = 'playing';
    }
    startSilentAudioKeepAlive();
    speakCurrentSentenceRef.current(
      currentPageRef.current,
      currentSentenceIndexRef.current,
      undefined,
      true
    );
  }, []);

  const handlePause = useCallback((reason: string = 'user_pause') => {
    const safeReason = typeof reason === 'string' ? reason : 'user_pause';
    const book = activeBookRef.current;
    if (shouldBePlayingRef.current) {
      recordTtsStopLog({
        event: 'pause',
        reason: safeReason,
        bookId: book?.id,
        page: currentPageRef.current,
        sentenceIndex: currentSentenceIndexRef.current,
      });
    }
    playbackSessionIdRef.current += 1;
    shouldBePlayingRef.current = false;
    setIsPlaying(false);
    setIsTtsConnecting(false);
    stopTtsAudioElement();
    if (book) {
      saveTtsPosition(book.id, currentPageRef.current, currentSentenceIndexRef.current);
    }
    if ('mediaSession' in navigator) {
      navigator.mediaSession.playbackState = 'paused';
    }
  }, []);

  const handleStop = useCallback(() => {
    const book = activeBookRef.current;
    if (book) {
      recordTtsStopLog({
        event: 'stop',
        reason: 'manual_stop',
        bookId: book.id,
        page: currentPageRef.current,
        sentenceIndex: currentSentenceIndexRef.current,
      });
    }
    playbackSessionIdRef.current += 1;
    shouldBePlayingRef.current = false;
    setIsPlaying(false);
    setIsTtsConnecting(false);
    setHighlightedPhraseIndex(null);
    setSleepTimeLeft(null);
    setSelectedSleepDuration(null);
    lastEndedGuardRef.current = '';
    chunkRetryRef.current = { key: '', attempts: 0 };
    stopTtsAudioElement();
    activeBookRef.current = null;
    setActiveAudioBook(null);
    if ('mediaSession' in navigator) {
      navigator.mediaSession.playbackState = 'none';
    }
  }, []);

  const handlePlayBook = useCallback(
    (book: Book, startPage?: number, startSentenceIndex?: number) => {
      const sameBook = activeBookRef.current?.id === book.id;

      let targetPage = startPage ?? book.currentPage ?? 1;
      let targetSentence = startSentenceIndex ?? 0;

      if (startPage === undefined && startSentenceIndex === undefined) {
        const savedPos = loadTtsPosition(book.id);
        if (savedPos && savedPos.page === targetPage) {
          const chunks = splitTextIntoChunks(book.content[targetPage - 1] || '', 200);
          if (savedPos.sentenceIndex < chunks.length) {
            targetSentence = savedPos.sentenceIndex;
          }
        }
      }

      targetPage = Math.max(1, Math.min(book.totalPages || 1, targetPage));

      if (!sameBook) {
        playbackSessionIdRef.current += 1;
        stopTtsAudioElement();
        lastPersistedPageRef.current = { bookId: book.id, page: targetPage };
      }

      activeBookRef.current = book;
      currentPageRef.current = targetPage;
      currentSentenceIndexRef.current = targetSentence;
      setActiveAudioBook(book);
      setCurrentPage(targetPage);
      setCurrentSentenceIndex(targetSentence);
      setHighlightedPhraseIndex(targetSentence);
      setTtsErrorMessage(null);
      saveTtsPosition(book.id, targetPage, targetSentence);
      notifyPageChangedIfNeeded(book, targetPage);

      lastEndedGuardRef.current = '';
      chunkRetryRef.current = { key: '', attempts: 0 };
      shouldBePlayingRef.current = true;
      setIsPlaying(true);
      if ('mediaSession' in navigator) {
        navigator.mediaSession.playbackState = 'playing';
      }
      startSilentAudioKeepAlive();
      speakCurrentSentenceRef.current(targetPage, targetSentence, undefined, true);
    },
    []
  );

  const handleTogglePlayPause = useCallback(() => {
    if (shouldBePlayingRef.current) {
      handlePause();
    } else {
      handlePlay();
    }
  }, [handlePause, handlePlay]);

  const handleSkipSentences = useCallback((delta: number) => {
    const book = activeBookRef.current;
    if (!book) return;

    let targetPage = currentPageRef.current;
    let targetIndex = currentSentenceIndexRef.current + delta;

    while (targetIndex < 0 && targetPage > 1) {
      targetPage -= 1;
      const prevChunks = splitTextIntoChunks(book.content[targetPage - 1] || '', 200);
      targetIndex += Math.max(1, prevChunks.length);
    }
    if (targetIndex < 0) targetIndex = 0;

    let currChunks = splitTextIntoChunks(book.content[targetPage - 1] || '', 200);
    while (targetIndex >= currChunks.length && targetPage < book.totalPages) {
      targetIndex -= Math.max(1, currChunks.length);
      targetPage += 1;
      currChunks = splitTextIntoChunks(book.content[targetPage - 1] || '', 200);
    }
    if (currChunks.length > 0 && targetIndex >= currChunks.length) {
      targetIndex = currChunks.length - 1;
    }

    const pageChanged = currentPageRef.current !== targetPage;
    currentPageRef.current = targetPage;
    currentSentenceIndexRef.current = targetIndex;
    lastEndedGuardRef.current = '';
    if (pageChanged) {
      setCurrentPage(targetPage);
      notifyPageChangedIfNeeded(book, targetPage);
    }
    setCurrentSentenceIndex(targetIndex);
    saveTtsPosition(book.id, targetPage, targetIndex);

    if (shouldBePlayingRef.current) {
      speakCurrentSentenceRef.current(targetPage, targetIndex, undefined, true);
    } else {
      setHighlightedPhraseIndex(targetIndex);
    }
  }, []);

  const handleSeekToPage = useCallback(
    (page: number, sentenceIndex = 0, keepPlayingState = true) => {
      const book = activeBookRef.current;
      if (!book) return;
      const safePage = Math.max(1, Math.min(book.totalPages || 1, page));
      const pageChanged = currentPageRef.current !== safePage;
      currentPageRef.current = safePage;
      currentSentenceIndexRef.current = sentenceIndex;
      lastEndedGuardRef.current = '';
      if (pageChanged) {
        setCurrentPage(safePage);
        notifyPageChangedIfNeeded(book, safePage);
      }
      setCurrentSentenceIndex(sentenceIndex);
      setHighlightedPhraseIndex(sentenceIndex > 0 ? sentenceIndex : null);
      saveTtsPosition(book.id, safePage, sentenceIndex);

      if (keepPlayingState && shouldBePlayingRef.current) {
        speakCurrentSentenceRef.current(safePage, sentenceIndex, undefined, true);
      }
    },
    []
  );

  const handleSetSpeed = useCallback((speed: number) => {
    setSpeechSpeedState(speed);
    speechSpeedRef.current = speed;
    if (typeof window !== 'undefined') {
      localStorage.setItem(TTS_SPEED_KEY, speed.toString());
    }
    const audio = ttsAudioRef.current;
    if (audio && !isPlayingPlaceholderRef.current) {
      audio.defaultPlaybackRate = speed;
      audio.playbackRate = speed;
    }
  }, []);

  const handleSetPitch = useCallback((pitch: number) => {
    const safePitch = Math.min(2.0, Math.max(0.5, pitch));
    setSpeechPitchState(safePitch);
    speechPitchRef.current = safePitch;
    if (typeof window !== 'undefined') {
      localStorage.setItem(TTS_PITCH_KEY, safePitch.toString());
    }
    const voiceId = normalizeToEdgeVoiceId(selectedVoiceUriRef.current);
    if (shouldBePlayingRef.current && voiceId !== 'pt-BR-AntonioNeural') {
      speakCurrentSentenceRef.current(
        currentPageRef.current,
        currentSentenceIndexRef.current,
        undefined,
        true
      );
    }
  }, []);

  const handleSetVoiceUri = useCallback(
    (uri: string) => {
      const normalizedUri = normalizeToEdgeVoiceUri(uri);
      const nextVoiceId = normalizeToEdgeVoiceId(normalizedUri);
      const prevVoiceId = normalizeToEdgeVoiceId(selectedVoiceUriRef.current);

      setSelectedVoiceUriState(normalizedUri);
      selectedVoiceUriRef.current = normalizedUri;
      setTtsErrorMessage(null);
      if (typeof window !== 'undefined') {
        localStorage.setItem(TTS_VOICE_URI_KEY, normalizedUri);
      }

      if (nextVoiceId !== prevVoiceId) {
        // Abort in-flight generation for the old voice, but KEEP all its cached IndexedDB audio!
        if (activeGenerationRef.current && activeGenerationRef.current.voiceId !== nextVoiceId) {
          activeGenerationRef.current.controller.abort();
        }
        generationQueueRef.current = [];
        lastEndedGuardRef.current = '';
        chunkRetryRef.current = { key: '', attempts: 0 };

        // Immediately hydrate cache status and start generating missing chunks for the new voice
        void syncLibraryStatusesAndQueue(libraryBooksRef.current, nextVoiceId, false);
      }

      if (shouldBePlayingRef.current) {
        speakCurrentSentenceRef.current(
          currentPageRef.current,
          currentSentenceIndexRef.current,
          normalizedUri,
          true
        );
      }
    },
    [syncLibraryStatusesAndQueue]
  );

  const handleSetSleepTimer = useCallback((minutes: number | null) => {
    if (minutes === null) {
      setSleepTimeLeft(null);
      setSelectedSleepDuration(null);
    } else {
      setSelectedSleepDuration(minutes);
      setSleepTimeLeft(minutes * 60);
    }
  }, []);

  const handleClearError = useCallback(() => {
    setTtsErrorMessage(null);
  }, []);

  const handleSyncBookMeta = useCallback((bookId: string, title: string, author: string) => {
    setActiveAudioBook((prev) => {
      if (!prev || prev.id !== bookId) return prev;
      if (prev.title === title && prev.author === author) return prev;
      return { ...prev, title, author };
    });
  }, []);

  const handleSyncBookDeleted = useCallback(
    (bookId: string) => {
      // Cancel any running or queued background generation for this book
      if (activeGenerationRef.current?.bookId === bookId) {
        activeGenerationRef.current.controller.abort();
      }
      generationQueueRef.current = generationQueueRef.current.filter((item) => item.bookId !== bookId);
      libraryBooksRef.current = libraryBooksRef.current.filter((b) => b.id !== bookId);
      evictBookFromMemoryCache(bookId);
      scheduleBookStatusUpdate(bookId, null, true);
      void deleteAudioForBook(bookId);

      if (activeBookRef.current?.id === bookId) {
        handleStop();
      }
    },
    [handleStop, scheduleBookStatusUpdate]
  );

  const handleSyncSettings = useCallback(
    (newSettings: AppSettings) => {
      settingsRef.current = newSettings;
      const nextSig = computePronunciationSignature(newSettings.pronunciations);
      if (nextSig !== lastPronunciationSigRef.current) {
        lastPronunciationSigRef.current = nextSig;
        if (libraryBooksRef.current.length > 0) {
          const currentVoiceId = normalizeToEdgeVoiceId(selectedVoiceUriRef.current);
          void syncLibraryStatusesAndQueue(libraryBooksRef.current, currentVoiceId, true);
        }
      }
    },
    [syncLibraryStatusesAndQueue]
  );

  const handleRegisterPagePersistCallback = useCallback(
    (cb: ((bookId: string, page: number, progress: number) => void) | null) => {
      onPagePersistRef.current = cb;
    },
    []
  );

  const handleIsCurrentlyPlaying = useCallback(() => {
    return shouldBePlayingRef.current;
  }, []);

  // Fresh callback refs for MediaSession, watchdog & sleep timer
  const handlePlayRef = useRef(handlePlay);
  const handlePauseRef = useRef(handlePause);
  const handleSkipSentencesRef = useRef(handleSkipSentences);
  const speakCurrentSentenceRef = useRef(speakCurrentSentence);
  const handleAudioEndedRef = useRef(handleAudioEnded);
  const syncLibraryStatusesAndQueueRef = useRef(syncLibraryStatusesAndQueue);

  handlePlayRef.current = handlePlay;
  handlePauseRef.current = handlePause;
  handleSkipSentencesRef.current = handleSkipSentences;
  speakCurrentSentenceRef.current = speakCurrentSentence;
  handleAudioEndedRef.current = handleAudioEnded;
  syncLibraryStatusesAndQueueRef.current = syncLibraryStatusesAndQueue;

  // Sleep Timer countdown
  useEffect(() => {
    if (sleepTimeLeft === null || sleepTimeLeft <= 0) return;

    const interval = setInterval(() => {
      setSleepTimeLeft((prev) => {
        if (prev === null || prev <= 1) {
          clearInterval(interval);
          handlePauseRef.current('sleep_timer');
          return null;
        }
        return prev - 1;
      });
    }, 1000);

    return () => clearInterval(interval);
  }, [sleepTimeLeft]);

  // Global MediaSession Metadata
  useEffect(() => {
    if (typeof window === 'undefined' || !('mediaSession' in navigator) || !activeAudioBook) {
      return;
    }

    try {
      const coverSrc = activeAudioBook.coverImage || '/icon.png';
      const coverType = coverSrc.startsWith('data:image/jpeg')
        ? 'image/jpeg'
        : coverSrc.startsWith('data:image/webp')
          ? 'image/webp'
          : 'image/png';

      navigator.mediaSession.metadata = new MediaMetadata({
        title: `${activeAudioBook.title} — Pág. ${currentPage}`,
        artist: activeAudioBook.author || 'Autor Desconhecido',
        album: 'Leitor YuBooks',
        artwork: [
          { src: coverSrc, sizes: '192x192', type: coverType },
          { src: coverSrc, sizes: '512x512', type: coverType },
        ],
      });
    } catch (e) {
      console.warn('[MediaSession] Failed to set metadata:', e);
    }
  }, [
    activeAudioBook?.id,
    activeAudioBook?.title,
    activeAudioBook?.author,
    activeAudioBook?.coverImage,
    currentPage,
  ]);

  // Global MediaSession Action Handlers
  useEffect(() => {
    if (typeof window === 'undefined' || !('mediaSession' in navigator)) return;

    const actions: Array<[MediaSessionAction, MediaSessionActionHandler]> = [
      ['play', () => handlePlayRef.current()],
      ['pause', () => handlePauseRef.current('mediasession_pause')],
      ['previoustrack', () => handleSkipSentencesRef.current(-3)],
      ['nexttrack', () => handleSkipSentencesRef.current(3)],
      ['seekbackward', () => handleSkipSentencesRef.current(-1)],
      ['seekforward', () => handleSkipSentencesRef.current(1)],
    ];

    for (const [action, handler] of actions) {
      try {
        navigator.mediaSession.setActionHandler(action, handler);
      } catch {
        // Ignore unsupported action
      }
    }

    return () => {
      for (const [action] of actions) {
        try {
          navigator.mediaSession.setActionHandler(action, null);
        } catch {
          // Ignore
        }
      }
    };
  }, []);

  // Global Background Watchdog & Online Resume
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const recoverPlaybackIfNeeded = (reason: string) => {
      const book = activeBookRef.current;
      if (!shouldBePlayingRef.current || !book) return;

      if ('mediaSession' in navigator) {
        navigator.mediaSession.playbackState = 'playing';
      }

      startSilentAudioKeepAlive();
      const audio = ttsAudioRef.current;
      if (!audio) return;

      const now = Date.now();
      const page = currentPageRef.current;
      const idx = currentSentenceIndexRef.current;
      const voiceId = normalizeToEdgeVoiceId(selectedVoiceUriRef.current);
      const chunkKey = `${book.id}:${voiceId}:${page}:${idx}`;

      if (isFetchingCurrentChunkRef.current || retryTimerRef.current) {
        if (
          isFetchingCurrentChunkRef.current &&
          fetchStartedAtRef.current > 0 &&
          now - fetchStartedAtRef.current > 24000
        ) {
          isFetchingCurrentChunkRef.current = false;
          fetchStartedAtRef.current = 0;
          if (chunkRetryRef.current.key !== chunkKey) {
            chunkRetryRef.current = { key: chunkKey, attempts: 0 };
          }
          if (chunkRetryRef.current.attempts < 1) {
            chunkRetryRef.current.attempts += 1;
            recordTtsStopLog({
              event: 'timeout',
              reason: `fetch_timeout:${reason} (tentando novamente)`,
              bookId: book.id,
              page,
              sentenceIndex: idx,
            });
            speakCurrentSentenceRef.current(page, idx, undefined, false);
          } else {
            chunkRetryRef.current = { key: '', attempts: 0 };
            failPlaybackWithVoiceError(
              voiceId,
              `Não foi possível carregar o áudio com ${getEdgeVoiceLabel(voiceId)} dentro do tempo limite. Tente novamente ou escolha outra voz.`
            );
          }
        }
        return;
      }

      if (isPlayingPlaceholderRef.current) {
        return;
      }

      if (audio.ended && !isSwappingSrcRef.current) {
        handleAudioEndedRef.current(`watchdog_ended:${reason}`);
        return;
      }

      if (
        !isSwappingSrcRef.current &&
        Number.isFinite(audio.duration) &&
        audio.duration > 0.3 &&
        audio.currentTime >= audio.duration - 0.15 &&
        now - lastAudioProgressAtRef.current > 1100
      ) {
        handleAudioEndedRef.current(`watchdog_at_eof:${reason}`);
        return;
      }

      if (audio.paused && !isSwappingSrcRef.current) {
        recordTtsStopLog({
          event: 'recover',
          reason: `resume_paused:${reason}`,
          bookId: book.id,
          page,
          sentenceIndex: idx,
        });
        const p = audio.play();
        if (p && typeof p.catch === 'function') {
          p.catch((err) => {
            if (!shouldBePlayingRef.current) return;
            const errName = (err as Error)?.name || '';
            if (errName === 'AbortError') return;
            failPlaybackWithVoiceError(
              voiceId,
              `Reprodução interrompida com ${getEdgeVoiceLabel(voiceId)}. Toque para retomar.`
            );
          });
        }
        return;
      }

      if (
        !isSwappingSrcRef.current &&
        chunkStartedAtRef.current > 0 &&
        now - chunkStartedAtRef.current > chunkExpectedMsRef.current
      ) {
        handleAudioEndedRef.current(`watchdog_chunk_timeout:${reason}`);
        return;
      }

      if (
        !isSwappingSrcRef.current &&
        !audio.paused &&
        lastAudioProgressAtRef.current > 0 &&
        now - lastAudioProgressAtRef.current > 5500
      ) {
        if (chunkRetryRef.current.key !== chunkKey) {
          chunkRetryRef.current = { key: chunkKey, attempts: 0 };
        }
        if (chunkRetryRef.current.attempts < 1) {
          chunkRetryRef.current.attempts += 1;
          recordTtsStopLog({
            event: 'stall',
            reason: `audio_stalled:${reason} (tentando novamente)`,
            bookId: book.id,
            page,
            sentenceIndex: idx,
          });
          speakCurrentSentenceRef.current(page, idx, undefined, false);
        } else {
          chunkRetryRef.current = { key: '', attempts: 0 };
          failPlaybackWithVoiceError(
            voiceId,
            `Áudio travado com ${getEdgeVoiceLabel(voiceId)}. Toque para tentar novamente.`
          );
        }
      }
    };

    const handleVisibilityChange = () =>
      recoverPlaybackIfNeeded(`visibility:${document.visibilityState}`);
    const handlePageHide = () => recoverPlaybackIfNeeded('pagehide');
    const handlePageShow = () => recoverPlaybackIfNeeded('pageshow');
    const handleFocus = () => recoverPlaybackIfNeeded('focus');
    const handleOnline = () => {
      recoverPlaybackIfNeeded('online');
      // Resume background audio generation for books waiting on connectivity
      if (libraryBooksRef.current.length > 0) {
        const currentVoiceId = normalizeToEdgeVoiceId(selectedVoiceUriRef.current);
        void syncLibraryStatusesAndQueueRef.current(libraryBooksRef.current, currentVoiceId, false);
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('pageshow', handlePageShow);
    window.addEventListener('focus', handleFocus);
    window.addEventListener('online', handleOnline);

    const watchdogInterval = setInterval(() => {
      recoverPlaybackIfNeeded('interval');
    }, 1000);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('pageshow', handlePageShow);
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('online', handleOnline);
      clearInterval(watchdogInterval);
    };
  }, []);

  const actionsValue = useMemo<AudioPlayerActions>(
    () => ({
      playBook: handlePlayBook,
      togglePlayPause: handleTogglePlayPause,
      play: handlePlay,
      pause: handlePause,
      stop: handleStop,
      skipSentences: handleSkipSentences,
      seekToPage: handleSeekToPage,
      setSpeed: handleSetSpeed,
      setPitch: handleSetPitch,
      setVoiceUri: handleSetVoiceUri,
      setSleepTimer: handleSetSleepTimer,
      clearError: handleClearError,
      syncBookMeta: handleSyncBookMeta,
      syncBookDeleted: handleSyncBookDeleted,
      syncSettings: handleSyncSettings,
      registerLibraryBooks: handleRegisterLibraryBooks,
      speakBook: handleSpeakBook,
      retryBookAudio: handleRetryBookAudio,
      registerPagePersistCallback: handleRegisterPagePersistCallback,
      isCurrentlyPlaying: handleIsCurrentlyPlaying,
    }),
    [
      handlePlayBook,
      handleTogglePlayPause,
      handlePlay,
      handlePause,
      handleStop,
      handleSkipSentences,
      handleSeekToPage,
      handleSetSpeed,
      handleSetPitch,
      handleSetVoiceUri,
      handleSetSleepTimer,
      handleClearError,
      handleSyncBookMeta,
      handleSyncBookDeleted,
      handleSyncSettings,
      handleRegisterLibraryBooks,
      handleSpeakBook,
      handleRetryBookAudio,
      handleRegisterPagePersistCallback,
      handleIsCurrentlyPlaying,
    ]
  );

  const stateValue = useMemo<AudioPlayerState>(
    () => ({
      activeAudioBook,
      isPlaying,
      isTtsConnecting,
      ttsErrorMessage,
      currentPage,
      currentSentenceIndex,
      highlightedPhraseIndex,
      progress,
      speechSpeed,
      speechPitch,
      selectedVoiceUri,
      neuralVoices,
      sleepTimeLeft,
      selectedSleepDuration,
      bookAudioStatuses,
    }),
    [
      activeAudioBook,
      isPlaying,
      isTtsConnecting,
      ttsErrorMessage,
      currentPage,
      currentSentenceIndex,
      highlightedPhraseIndex,
      progress,
      speechSpeed,
      speechPitch,
      selectedVoiceUri,
      neuralVoices,
      sleepTimeLeft,
      selectedSleepDuration,
      bookAudioStatuses,
    ]
  );

  return (
    <AudioPlayerActionsContext.Provider value={actionsValue}>
      <AudioPlayerStateContext.Provider value={stateValue}>
        {/* Dedicated silent keep-alive <audio playsInline loop> */}
        <audio
          ref={keepAliveAudioRef}
          src={silentWavUrl || undefined}
          playsInline
          loop
          preload="auto"
          aria-hidden="true"
          className="fixed w-0 h-0 opacity-0 pointer-events-none"
        />
        {/* Global persistent TTS <audio playsInline> element */}
        <audio
          ref={ttsAudioRef}
          playsInline
          preload="auto"
          onEnded={() => handleAudioEndedRef.current('onEnded')}
          onPause={() => {
            const audio = ttsAudioRef.current;
            if (
              !audio ||
              !shouldBePlayingRef.current ||
              isSwappingSrcRef.current ||
              isFetchingCurrentChunkRef.current ||
              audio.ended
            ) {
              return;
            }
            const book = activeBookRef.current;
            const page = currentPageRef.current;
            const idx = currentSentenceIndexRef.current;
            recordTtsStopLog({
              event: 'unexpected_pause',
              reason: 'audio_onpause_unexpected',
              bookId: book?.id,
              page,
              sentenceIndex: idx,
            });
            setTimeout(() => {
              const cur = ttsAudioRef.current;
              if (
                !cur ||
                !shouldBePlayingRef.current ||
                isSwappingSrcRef.current ||
                isFetchingCurrentChunkRef.current ||
                cur.ended ||
                !cur.paused
              ) {
                return;
              }
              cur.play().catch((err) => {
                if (!shouldBePlayingRef.current) return;
                const errName = (err as Error)?.name || '';
                if (errName === 'AbortError') return;
                const voiceId = normalizeToEdgeVoiceId(selectedVoiceUriRef.current);
                failPlaybackWithVoiceError(
                  voiceId,
                  `Reprodução pausada com ${getEdgeVoiceLabel(voiceId)}. Toque para retomar.`
                );
              });
            }, 150);
          }}
          onError={() => {
            if (!isPlayingPlaceholderRef.current && shouldBePlayingRef.current) {
              const book = activeBookRef.current;
              const page = currentPageRef.current;
              const idx = currentSentenceIndexRef.current;
              const voiceId = normalizeToEdgeVoiceId(selectedVoiceUriRef.current);
              const chunkKey = `${book?.id}:${voiceId}:${page}:${idx}`;
              const mediaErr = ttsAudioRef.current?.error?.code ?? 'unknown';
              setIsTtsConnecting(false);
              if (chunkRetryRef.current.key !== chunkKey) {
                chunkRetryRef.current = { key: chunkKey, attempts: 0 };
              }
              if (chunkRetryRef.current.attempts < 1 && book) {
                chunkRetryRef.current.attempts += 1;
                recordTtsStopLog({
                  event: 'error',
                  reason: `audio_element_error_code_${mediaErr} (tentando novamente)`,
                  bookId: book.id,
                  page,
                  sentenceIndex: idx,
                });
                const rawText = book.content[page - 1] || '';
                const chunks = splitTextIntoChunks(rawText, 200);
                const sent = chunks[idx];
                if (sent) {
                  evictAudioBlobFromCache(
                    book.id,
                    voiceId,
                    page,
                    idx,
                    hashText(applyPronunciationRules(sent))
                  );
                }
                retryTimerRef.current = setTimeout(() => {
                  retryTimerRef.current = null;
                  if (shouldBePlayingRef.current) {
                    speakCurrentSentenceRef.current(page, idx, undefined, false);
                  }
                }, 400);
              } else {
                chunkRetryRef.current = { key: '', attempts: 0 };
                failPlaybackWithVoiceError(
                  voiceId,
                  `Erro ao reproduzir o áudio com ${getEdgeVoiceLabel(voiceId)}. Tente novamente.`
                );
              }
            }
          }}
          onStalled={() => {
            if (!shouldBePlayingRef.current || isSwappingSrcRef.current || isFetchingCurrentChunkRef.current) return;
            recordTtsStopLog({
              event: 'stall',
              reason: 'audio_onstalled',
              bookId: activeBookRef.current?.id,
              page: currentPageRef.current,
              sentenceIndex: currentSentenceIndexRef.current,
            });
          }}
          onWaiting={() => {
            if (!shouldBePlayingRef.current || isSwappingSrcRef.current) return;
            lastAudioProgressAtRef.current = Date.now();
          }}
          onLoadedMetadata={() => {
            const audio = ttsAudioRef.current;
            if (audio && !isPlayingPlaceholderRef.current) {
              const rate = Math.max(0.5, speechSpeedRef.current);
              audio.defaultPlaybackRate = rate;
              audio.playbackRate = rate;
              if (Number.isFinite(audio.duration) && audio.duration > 0) {
                chunkExpectedMsRef.current = Math.max(
                  10000,
                  Math.ceil((audio.duration / rate) * 1000) + 8000
                );
              }
            }
          }}
          onPlay={() => {
            const audio = ttsAudioRef.current;
            if (audio && !isPlayingPlaceholderRef.current) {
              isSwappingSrcRef.current = false;
              audio.playbackRate = speechSpeedRef.current;
              lastAudioProgressAtRef.current = Date.now();
            }
          }}
          onPlaying={() => {
            isSwappingSrcRef.current = false;
            lastAudioProgressAtRef.current = Date.now();
            if ('mediaSession' in navigator && shouldBePlayingRef.current) {
              navigator.mediaSession.playbackState = 'playing';
            }
          }}
          onTimeUpdate={() => {
            const audio = ttsAudioRef.current;
            if (!audio || isPlayingPlaceholderRef.current || !shouldBePlayingRef.current) return;
            if (Math.abs(audio.currentTime - lastAudioCurrentTimeRef.current) > 0.05) {
              lastAudioCurrentTimeRef.current = audio.currentTime;
              lastAudioProgressAtRef.current = Date.now();
            }
            if (audio.currentTime >= 3.0 && chunkRetryRef.current.attempts > 0) {
              const voiceId = normalizeToEdgeVoiceId(selectedVoiceUriRef.current);
              const curKey = `${activeBookRef.current?.id}:${voiceId}:${currentPageRef.current}:${currentSentenceIndexRef.current}`;
              if (chunkRetryRef.current.key === curKey) {
                chunkRetryRef.current = { key: '', attempts: 0 };
              }
            }
            if (
              Number.isFinite(audio.duration) &&
              audio.duration > 0 &&
              audio.currentTime / audio.duration >= 0.4 &&
              activeBookRef.current
            ) {
              const p = currentPageRef.current;
              const i = currentSentenceIndexRef.current;
              const key = `${activeBookRef.current.id}:${p}:${i}`;
              if (lastPrefetchCheckKeyRef.current !== key) {
                lastPrefetchCheckKeyRef.current = key;
                prefetchUpcomingChunks(
                  activeBookRef.current,
                  p,
                  i + 1,
                  normalizeToEdgeVoiceId(selectedVoiceUriRef.current),
                  2
                );
              }
            }
          }}
          aria-hidden="true"
          className="fixed w-0 h-0 opacity-0 pointer-events-none"
        />
        {children}
      </AudioPlayerStateContext.Provider>
    </AudioPlayerActionsContext.Provider>
  );
}

export function useAudioPlayerState(): AudioPlayerState {
  const ctx = useContext(AudioPlayerStateContext);
  if (!ctx) {
    throw new Error('useAudioPlayerState must be used inside AudioPlayerProvider');
  }
  return ctx;
}

export function useAudioPlayerActions(): AudioPlayerActions {
  const ctx = useContext(AudioPlayerActionsContext);
  if (!ctx) {
    throw new Error('useAudioPlayerActions must be used inside AudioPlayerProvider');
  }
  return ctx;
}
