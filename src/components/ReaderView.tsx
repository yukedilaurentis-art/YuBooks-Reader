import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  ChevronLeft, ChevronRight, Moon, Play, Pause,
  Bookmark, Highlighter, List, Search,
  Timer, Check, MoreVertical, X, Copy, Underline,
  AlignLeft, AlignCenter, AlignJustify, Trash2, BookOpen
} from 'lucide-react';
import { Book, Annotation, AppSettings } from '../types';
import {
  splitTextIntoChunks,
  saveTtsPosition,
  normalizeToEdgeVoiceUri,
  getApiUrl,
} from '../utils/ttsUtils';
import {
  useAudioPlayerActions,
  useAudioPlayerState,
} from '../contexts/AudioPlayerContext';

type DictLookupState = {
  word: string;
  loading: boolean;
  found: boolean;
  lemma?: string;
  partOfSpeech?: string;
  definition?: string;
};

const clientDictCache = new Map<string, Omit<DictLookupState, 'loading'>>();

interface ReaderViewProps {
  book: Book;
  onClose: () => void;
  onUpdateBookProgress: (bookId: string, page: number, progress: number, notes?: Annotation[], bookmarks?: number[]) => void;
  onRenameBook?: (bookId: string, newTitle: string, newAuthor: string) => void;
  onDeleteBook?: (bookId: string) => void;
  accentColor: string;
  settings?: AppSettings;
}

export default function ReaderView({
  book,
  onClose,
  onUpdateBookProgress,
  onRenameBook,
  onDeleteBook,
  accentColor,
}: ReaderViewProps) {
  const audioState = useAudioPlayerState();
  const audioActions = useAudioPlayerActions();

  const isThisBookActiveAudio = audioState.activeAudioBook?.id === book.id;
  const isPlaying = isThisBookActiveAudio && audioState.isPlaying;
  const isTtsConnecting = isThisBookActiveAudio && audioState.isTtsConnecting;
  const ttsErrorMessage = isThisBookActiveAudio ? audioState.ttsErrorMessage : null;
  const highlightedPhraseIndex = isThisBookActiveAudio ? audioState.highlightedPhraseIndex : null;
  const sleepTimeLeft = audioState.sleepTimeLeft;
  const selectedSleepDuration = audioState.selectedSleepDuration;
  const speechSpeed = audioState.speechSpeed;
  const speechPitch = audioState.speechPitch;
  const selectedVoiceUri = audioState.selectedVoiceUri;
  const neuralVoices = audioState.neuralVoices;

  // Navigation & Screen HUD
  const [currentPage, setCurrentPage] = useState(() =>
    isThisBookActiveAudio ? audioState.currentPage : book.currentPage
  );
  const [showHUD, setShowHUD] = useState(true);

  type ReaderFontFamily = 'sans' | 'serif' | 'mono';
  type ReaderThemeId = 'black' | 'dark' | 'sepia' | 'light';
  type ReaderPrefs = {
    fontSize: number;
    fontFamily: ReaderFontFamily;
    lineHeight: number;
    marginSize: number;
    textAlignment: 'left' | 'center' | 'justify';
    readerTheme: ReaderThemeId;
    scaleFactor: number;
  };
  const DEFAULT_READER_PREFS: ReaderPrefs = {
    fontSize: 16,
    fontFamily: 'sans',
    lineHeight: 1.6,
    marginSize: 18,
    textAlignment: 'justify',
    readerTheme: 'black',
    scaleFactor: 1.0,
  };
  const [readerPrefs, setReaderPrefs] = useState<ReaderPrefs>(() => {
    try {
      const saved = localStorage.getItem('yubooks_reader_prefs_v1');
      if (saved) {
        const parsed = JSON.parse(saved);
        return {
          fontSize: typeof parsed.fontSize === 'number' ? Math.max(13, Math.min(26, parsed.fontSize)) : DEFAULT_READER_PREFS.fontSize,
          fontFamily: ['sans', 'serif', 'mono'].includes(parsed.fontFamily) ? parsed.fontFamily : DEFAULT_READER_PREFS.fontFamily,
          lineHeight: typeof parsed.lineHeight === 'number' ? parsed.lineHeight : DEFAULT_READER_PREFS.lineHeight,
          marginSize: typeof parsed.marginSize === 'number' ? parsed.marginSize : DEFAULT_READER_PREFS.marginSize,
          textAlignment: ['left', 'center', 'justify'].includes(parsed.textAlignment) ? parsed.textAlignment : DEFAULT_READER_PREFS.textAlignment,
          readerTheme: ['black', 'dark', 'sepia', 'light'].includes(parsed.readerTheme) ? parsed.readerTheme : DEFAULT_READER_PREFS.readerTheme,
          scaleFactor: typeof parsed.scaleFactor === 'number' ? Math.max(0.8, Math.min(1.25, parsed.scaleFactor)) : DEFAULT_READER_PREFS.scaleFactor,
        };
      }
    } catch {
      // ignore storage errors
    }
    return DEFAULT_READER_PREFS;
  });

  useEffect(() => {
    try {
      localStorage.setItem('yubooks_reader_prefs_v1', JSON.stringify(readerPrefs));
    } catch {
      // ignore storage errors
    }
  }, [readerPrefs]);

  const updateReaderPref = <K extends keyof ReaderPrefs>(key: K, value: ReaderPrefs[K]) => {
    setReaderPrefs((prev) => ({ ...prev, [key]: value }));
  };

  const { fontSize, fontFamily, lineHeight, marginSize, textAlignment, readerTheme, scaleFactor } = readerPrefs;

  // Annotation, Notes & Bookmarks
  const [annotations, setAnnotations] = useState<Annotation[]>(book.notes || []);
  const [bookmarks, setBookmarks] = useState<number[]>(book.bookmarks || []);
  const [selectedText, setSelectedText] = useState('');
  const [showAnnotationCreator, setShowAnnotationCreator] = useState(false);
  const [activeNoteComment, setActiveNoteComment] = useState('');
  const [activeHighlightColor, setActiveHighlightColor] = useState('yellow');
  const [activeAnnotationType, setActiveAnnotationType] = useState<'highlight' | 'underline' | 'strikethrough'>('highlight');

  // Discrete Long-Press Dictionary State (never triggers on single tap)
  const [dictState, setDictState] = useState<DictLookupState | null>(null);
  const dictTimerRef = useRef<number | null>(null);
  const dictAbortRef = useRef<AbortController | null>(null);
  const dismissedDictWordRef = useRef<string>('');

  // Search inside book
  const [showBookSearch, setShowBookSearch] = useState(false);
  const [bookSearchQuery, setBookSearchQuery] = useState('');
  const [currentMatchIndex, setCurrentMatchIndex] = useState(0);

  // Night Mode / Moon Options & Battery Saver Mode
  const [showMoonOptions, setShowMoonOptions] = useState(false);
  const [isBatterySaverActive, setIsBatterySaverActive] = useState(false);

  // Voice Selector Popup, Side Drawer (Chapters/Bookmarks), and Typography Panel ("A")
  const [showVoiceSelector, setShowVoiceSelector] = useState(false);
  const [showSideDrawer, setShowSideDrawer] = useState<'chapters' | 'bookmarks' | null>(null);
  const [showTypographyPanel, setShowTypographyPanel] = useState(false);
  const voiceMenuRef = useRef<HTMLDivElement>(null);
  const voicePanelRef = useRef<HTMLDivElement>(null);
  const moonMenuRef = useRef<HTMLDivElement>(null);
  const moonPanelRef = useRef<HTMLDivElement>(null);
  const suppressHudToggleRef = useRef(false);

  useEffect(() => {
    if (!showVoiceSelector && !showMoonOptions) return;
    const handleOutsidePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (
        showVoiceSelector &&
        target &&
        !voiceMenuRef.current?.contains(target) &&
        !voicePanelRef.current?.contains(target)
      ) {
        setShowVoiceSelector(false);
        suppressHudToggleRef.current = true;
      }
      if (
        showMoonOptions &&
        target &&
        !moonMenuRef.current?.contains(target) &&
        !moonPanelRef.current?.contains(target)
      ) {
        setShowMoonOptions(false);
        suppressHudToggleRef.current = true;
      }
    };
    document.addEventListener('pointerdown', handleOutsidePointerDown, true);
    return () => document.removeEventListener('pointerdown', handleOutsidePointerDown, true);
  }, [showVoiceSelector, showMoonOptions]);

  // Rename Modal
  const [isRenaming, setIsRenaming] = useState(false);
  const [newTitle, setNewTitle] = useState(book.title);
  const [newAuthor, setNewAuthor] = useState(book.author);

  const readerContentRef = useRef<HTMLDivElement>(null);
  const prevAudioPageRef = useRef<number>(audioState.currentPage);
  const lastSyncedRef = useRef<{
    page: number;
    notesLen: number;
    notesRef: Annotation[];
    bookmarksLen: number;
    bookmarksRef: number[];
  }>({
    page: book.currentPage,
    notesLen: (book.notes || []).length,
    notesRef: book.notes || [],
    bookmarksLen: (book.bookmarks || []).length,
    bookmarksRef: book.bookmarks || [],
  });

  useEffect(() => {
    setNewTitle(book.title);
    setNewAuthor(book.author);
  }, [book.title, book.author]);

  // Reset local reader UI state if user switches to a different book
  useEffect(() => {
    setAnnotations(book.notes || []);
    setBookmarks(book.bookmarks || []);
    setCurrentPage(isThisBookActiveAudio ? audioState.currentPage : book.currentPage);
    lastSyncedRef.current = {
      page: isThisBookActiveAudio ? audioState.currentPage : book.currentPage,
      notesLen: (book.notes || []).length,
      notesRef: book.notes || [],
      bookmarksLen: (book.bookmarks || []).length,
      bookmarksRef: book.bookmarks || [],
    };
  }, [book.id]);

  // Follow auto-advancing page when global audio player is reading THIS book
  useEffect(() => {
    if (!isThisBookActiveAudio) return;
    if (prevAudioPageRef.current !== audioState.currentPage) {
      prevAudioPageRef.current = audioState.currentPage;
      setCurrentPage(audioState.currentPage);
    }
  }, [isThisBookActiveAudio, audioState.currentPage]);

  // Discrete dictionary lookup ONLY when user long-presses / selects a single word inside reading text
  useEffect(() => {
    const handleSelectionChange = () => {
      if (dictTimerRef.current) {
        window.clearTimeout(dictTimerRef.current);
        dictTimerRef.current = null;
      }

      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || !sel.rangeCount) {
        dismissedDictWordRef.current = '';
        setDictState(null);
        return;
      }

      const container = readerContentRef.current;
      const anchorNode = sel.anchorNode;
      if (!container || !anchorNode || !container.contains(anchorNode)) {
        return;
      }

      const raw = sel.toString().trim();
      const cleaned = raw.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '');
      // Only lookup a single word (no spaces, 2-40 letters)
      if (!cleaned || cleaned.length < 2 || cleaned.length > 40 || /\s/.test(cleaned)) {
        setDictState(null);
        return;
      }

      const key = cleaned.toLowerCase();
      if (dismissedDictWordRef.current === key) {
        return;
      }

      dictTimerRef.current = window.setTimeout(() => {
        const cached = clientDictCache.get(key);
        if (cached) {
          setDictState({ ...cached, loading: false });
          return;
        }

        dictAbortRef.current?.abort();
        const controller = new AbortController();
        dictAbortRef.current = controller;

        setDictState({ word: cleaned, loading: true, found: false });
        fetch(getApiUrl(`/api/dictionary/define?word=${encodeURIComponent(cleaned)}`), {
          signal: controller.signal,
        })
          .then((r) => (r.ok ? r.json() : null))
          .then((data) => {
            if (controller.signal.aborted) return;
            const resolved: Omit<DictLookupState, 'loading'> =
              data?.found && data?.definition
                ? {
                    word: data.word || cleaned,
                    found: true,
                    lemma: data.lemma && data.lemma !== key ? data.lemma : undefined,
                    partOfSpeech: data.partOfSpeech || undefined,
                    definition: data.definition,
                  }
                : { word: cleaned, found: false };
            clientDictCache.set(key, resolved);
            setDictState({ ...resolved, loading: false });
          })
          .catch(() => {
            if (!controller.signal.aborted) {
              setDictState({ word: cleaned, found: false, loading: false });
            }
          });
      }, 280);
    };

    document.addEventListener('selectionchange', handleSelectionChange);
    return () => {
      document.removeEventListener('selectionchange', handleSelectionChange);
      if (dictTimerRef.current) window.clearTimeout(dictTimerRef.current);
      dictAbortRef.current?.abort();
    };
  }, []);

  // Synchronize book progress/notes/bookmarks back to parent ONLY when actually changed
  useEffect(() => {
    const prev = lastSyncedRef.current;
    const changed =
      prev.page !== currentPage ||
      prev.notesLen !== annotations.length ||
      prev.notesRef !== annotations ||
      prev.bookmarksLen !== bookmarks.length ||
      prev.bookmarksRef !== bookmarks;

    if (!changed) return;

    lastSyncedRef.current = {
      page: currentPage,
      notesLen: annotations.length,
      notesRef: annotations,
      bookmarksLen: bookmarks.length,
      bookmarksRef: bookmarks,
    };

    const calcProgress = Math.round(((currentPage - 1) / (book.totalPages - 1 || 1)) * 100);
    onUpdateBookProgress(book.id, currentPage, calcProgress, annotations, bookmarks);
  }, [currentPage, annotations, bookmarks, book.id, book.totalPages, onUpdateBookProgress]);

  // Memoize current page chunks so sentence highlighting is fast
  const currentPageSentences = useMemo(() => {
    return splitTextIntoChunks(book.content[currentPage - 1] || '', 200);
  }, [book.content, currentPage]);

  // Auto-detect chapter headings across the book
  const detectedChapters = useMemo(() => {
    const headingRegex = /^(cap[ií]tulo|chapter|parte|part|pr[oó]logo|prologue|ep[ií]logo|epilogue|introdu[cç][aã]o|introduction|pref[aá]cio|preface|ato|act|livro|book|se[cç][aã]o|section)\b[\s:.\-–—0-9IVXLCDM]*/i;
    const romanRegex = /^(I|II|III|IV|V|VI|VII|VIII|IX|X|XI|XII|XIII|XIV|XV|XVI|XVII|XVIII|XIX|XX)\.?$/;
    const found: { title: string; page: number }[] = [];

    book.content.forEach((pageText, pageIdx) => {
      if (!pageText) return;
      const lines = pageText
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l.length > 0)
        .slice(0, 8);

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (line.length <= 72 && headingRegex.test(line) && !/[,;]$/.test(line)) {
          let label = line;
          const next = lines[i + 1];
          if (
            next &&
            next.length <= 48 &&
            !/[.!?]$/.test(next) &&
            /^(cap[ií]tulo|chapter|parte|part)\s+([0-9]+|[IVXLCDM]+)\.?$/i.test(line)
          ) {
            label = `${line} — ${next}`;
          }
          found.push({ title: label, page: pageIdx + 1 });
          break;
        }
        if (i <= 2 && romanRegex.test(line)) {
          const next = lines[i + 1];
          const label = next && next.length <= 48 && !/[.!?]$/.test(next) ? `${line} — ${next}` : `Capítulo ${line}`;
          found.push({ title: label, page: pageIdx + 1 });
          break;
        }
      }
    });

    return found;
  }, [book.content]);

  // In-book search matches across all pages
  const searchMatches = useMemo(() => {
    const query = bookSearchQuery.trim().toLowerCase();
    if (!query || query.length < 2) return [];

    const results: { page: number; snippet: string; indexInPage: number }[] = [];
    book.content.forEach((pageText, pageIdx) => {
      if (!pageText) return;
      const lowerText = pageText.toLowerCase();
      let pos = lowerText.indexOf(query);
      while (pos !== -1) {
        const start = Math.max(0, pos - 30);
        const end = Math.min(pageText.length, pos + query.length + 30);
        const snippet =
          (start > 0 ? '...' : '') +
          pageText.substring(start, end) +
          (end < pageText.length ? '...' : '');
        results.push({
          page: pageIdx + 1,
          snippet,
          indexInPage: pos,
        });
        pos = lowerText.indexOf(query, pos + 1);
      }
    });

    return results;
  }, [bookSearchQuery, book.content]);


  const jumpToPage = (targetPage: number) => {
    const safePage = Math.max(1, Math.min(book.totalPages || 1, targetPage));
    setCurrentPage(safePage);
    saveTtsPosition(book.id, safePage, 0);
    if (isThisBookActiveAudio) {
      prevAudioPageRef.current = safePage;
      audioActions.seekToPage(safePage, 0, true);
    }
  };

  const handlePlayOrPause = () => {
    if (isThisBookActiveAudio) {
      if (isPlaying) {
        audioActions.pause();
      } else {
        audioActions.play();
      }
    } else {
      // Starting playback on this book cleanly stops any previous book
      audioActions.playBook(book, currentPage, 0);
    }
  };

  const handleSkipSeconds = (seconds: number) => {
    const delta = seconds > 0 ? 1 : -1;
    if (isThisBookActiveAudio) {
      audioActions.skipSentences(delta);
    } else {
      const nextPage = Math.max(1, Math.min(book.totalPages || 1, currentPage + delta));
      jumpToPage(nextPage);
    }
  };

  // Text Selection for Highlights & Notes
  const handleTextSelection = () => {
    const selection = window.getSelection();
    if (selection && selection.toString().trim().length > 0) {
      setSelectedText(selection.toString());
      setShowAnnotationCreator(true);
    }
  };

  const handleQuickHighlight = () => {
    if (!selectedText.trim()) return;
    const newAnnotation: Annotation = {
      id: Math.random().toString(36).substr(2, 9),
      page: currentPage,
      text: selectedText,
      color: activeHighlightColor,
      type: 'highlight',
      createdAt: new Date().toISOString(),
    };
    setAnnotations((prev) => [...prev, newAnnotation]);
    setSelectedText('');
    setShowAnnotationCreator(false);
    window.getSelection()?.removeAllRanges();
  };

  const handleQuickUnderline = () => {
    if (!selectedText.trim()) return;
    const newAnnotation: Annotation = {
      id: Math.random().toString(36).substr(2, 9),
      page: currentPage,
      text: selectedText,
      color: activeHighlightColor,
      type: 'underline',
      createdAt: new Date().toISOString(),
    };
    setAnnotations((prev) => [...prev, newAnnotation]);
    setSelectedText('');
    setShowAnnotationCreator(false);
    window.getSelection()?.removeAllRanges();
  };

  const handleCopyText = () => {
    if (!selectedText) return;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard
          .writeText(selectedText)
          .then(() => {
            alert('Texto copiado com sucesso!');
            setSelectedText('');
            setShowAnnotationCreator(false);
            window.getSelection()?.removeAllRanges();
          })
          .catch(() => fallbackCopy(selectedText));
      } else {
        fallbackCopy(selectedText);
      }
    } catch {
      fallbackCopy(selectedText);
    }
  };

  const fallbackCopy = (text: string) => {
    const textArea = document.createElement('textarea');
    textArea.value = text;
    textArea.style.position = 'fixed';
    textArea.style.left = '-9999px';
    document.body.appendChild(textArea);
    textArea.focus();
    textArea.select();
    try {
      document.execCommand('copy');
      alert('Texto copiado com sucesso!');
    } catch (err) {
      console.error('Fallback copy failed', err);
    }
    document.body.removeChild(textArea);
    setSelectedText('');
    setShowAnnotationCreator(false);
    window.getSelection()?.removeAllRanges();
  };

  const handleAddAnnotation = () => {
    if (!selectedText.trim()) return;
    const newAnnotation: Annotation = {
      id: Math.random().toString(36).substr(2, 9),
      page: currentPage,
      text: selectedText,
      comment: activeNoteComment.trim() ? activeNoteComment.trim() : undefined,
      color: activeHighlightColor,
      type: activeAnnotationType,
      createdAt: new Date().toISOString(),
    };
    setAnnotations((prev) => [...prev, newAnnotation]);
    setSelectedText('');
    setActiveNoteComment('');
    setShowAnnotationCreator(false);
    window.getSelection()?.removeAllRanges();
  };

  const toggleBookmark = () => {
    if (bookmarks.includes(currentPage)) {
      setBookmarks((prev) => prev.filter((p) => p !== currentPage));
    } else {
      setBookmarks((prev) => [...prev, currentPage]);
    }
  };

  const renderHighlightedContent = () => {
    const rawText = book.content[currentPage - 1];
    if (!rawText) return '';

    const pageAnnotations = annotations.filter((ann) => ann.page === currentPage);
    const searchMatch = bookSearchQuery.trim();

    if (isPlaying && highlightedPhraseIndex !== null) {
      return (
        <p className="leading-relaxed whitespace-pre-wrap">
          {currentPageSentences.map((sentence, idx) => {
            const isHighlighted = idx === highlightedPhraseIndex;
            return (
              <span
                key={idx}
                className={`transition-all duration-300 rounded px-0.5 ${
                  isHighlighted
                    ? 'bg-purple-500/30 text-purple-900 dark:text-purple-100 font-medium shadow-[0_0_8px_rgba(168,85,247,0.4)]'
                    : ''
                }`}
              >
                {sentence}{' '}
              </span>
            );
          })}
        </p>
      );
    }

    if (pageAnnotations.length === 0 && !searchMatch) {
      return <p className="leading-relaxed whitespace-pre-wrap">{rawText}</p>;
    }

    type Segment = {
      start: number;
      end: number;
      type: 'search' | 'annotation';
      ann?: Annotation;
    };
    const segments: Segment[] = [];

    if (searchMatch.length >= 2) {
      try {
        const escaped = searchMatch.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&');
        const regex = new RegExp(escaped, 'gi');
        let match;
        while ((match = regex.exec(rawText)) !== null) {
          segments.push({
            start: match.index,
            end: match.index + match[0].length,
            type: 'search',
          });
        }
      } catch (e) {
        console.error('Regex search error:', e);
      }
    }

    pageAnnotations.forEach((ann) => {
      if (ann.text && ann.text.trim()) {
        try {
          const escaped = ann.text.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&');
          const regex = new RegExp(escaped, 'gi');
          let match;
          while ((match = regex.exec(rawText)) !== null) {
            segments.push({
              start: match.index,
              end: match.index + match[0].length,
              type: 'annotation',
              ann,
            });
          }
        } catch (e) {
          console.error('Regex annotation error:', e);
        }
      }
    });

    segments.sort((a, b) => {
      if (a.start !== b.start) return a.start - b.start;
      return b.end - b.start - (a.end - a.start);
    });

    const nonOverlapping: Segment[] = [];
    let lastEnd = 0;
    for (const seg of segments) {
      if (seg.start >= lastEnd) {
        nonOverlapping.push(seg);
        lastEnd = seg.end;
      }
    }

    const elements: React.ReactNode[] = [];
    let currentIndex = 0;

    nonOverlapping.forEach((seg, idx) => {
      if (seg.start > currentIndex) {
        elements.push(
          <span key={`text-${currentIndex}`}>
            {rawText.substring(currentIndex, seg.start)}
          </span>
        );
      }

      const matchStr = rawText.substring(seg.start, seg.end);

      if (seg.type === 'search') {
        elements.push(
          <mark
            key={`search-${idx}`}
            className="bg-amber-400 dark:bg-amber-500/40 text-black dark:text-amber-100 rounded px-1 font-semibold ring-2 ring-amber-400/30 shadow-[0_0_12px_rgba(245,158,11,0.5)]"
          >
            {matchStr}
          </mark>
        );
      } else if (seg.type === 'annotation' && seg.ann) {
        const color = seg.ann.color;
        const type = seg.ann.type;
        let styleClass = '';
        if (type === 'highlight') {
          const bgColors: Record<string, string> = {
            yellow: 'bg-yellow-400/30 text-yellow-950 dark:text-yellow-100 border-b border-yellow-400/30',
            blue: 'bg-blue-400/30 text-blue-950 dark:text-blue-100 border-b border-blue-400/30',
            green: 'bg-emerald-400/30 text-emerald-950 dark:text-emerald-100 border-b border-emerald-400/30',
            pink: 'bg-pink-400/30 text-pink-950 dark:text-pink-100 border-b border-pink-400/30',
            purple: 'bg-purple-400/30 text-purple-950 dark:text-purple-100 border-b border-purple-400/30',
          };
          styleClass = bgColors[color] || bgColors.yellow;
        } else if (type === 'underline') {
          const borderColors: Record<string, string> = {
            yellow: 'border-b-2 border-yellow-400',
            blue: 'border-b-2 border-blue-400',
            green: 'border-b-2 border-emerald-400',
            pink: 'border-b-2 border-pink-400',
            purple: 'border-b-2 border-purple-400',
          };
          styleClass = borderColors[color] || borderColors.yellow;
        } else if (type === 'strikethrough') {
          const lineColors: Record<string, string> = {
            yellow: 'line-through decoration-yellow-400 decoration-2',
            blue: 'line-through decoration-blue-400 decoration-2',
            green: 'line-through decoration-emerald-400 decoration-2',
            pink: 'line-through decoration-pink-400 decoration-2',
            purple: 'line-through decoration-purple-400 decoration-2',
          };
          styleClass = lineColors[color] || lineColors.yellow;
        }

        elements.push(
          <span
            key={`ann-${idx}`}
            className={`px-0.5 rounded ${styleClass} cursor-help transition-all`}
            title={seg.ann.comment ? `Nota: ${seg.ann.comment}` : undefined}
          >
            {matchStr}
          </span>
        );
      }

      currentIndex = seg.end;
    });

    if (currentIndex < rawText.length) {
      elements.push(
        <span key="text-suffix">{rawText.substring(currentIndex)}</span>
      );
    }

    return (
      <p className="leading-relaxed whitespace-pre-wrap relative select-text">
        {elements}
        {pageAnnotations.length > 0 && (
          <span className="block mt-4 pt-4 border-t border-white/5 text-[11px] text-gray-500 italic select-none">
            * Contém {pageAnnotations.length} destaque(s) nesta página.
          </span>
        )}
      </p>
    );
  };

  const formatSleepTimer = () => {
    if (sleepTimeLeft === null) return '';
    const m = Math.floor(sleepTimeLeft / 60);
    const s = sleepTimeLeft % 60;
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  };

  const effectiveVoiceUri = normalizeToEdgeVoiceUri(selectedVoiceUri);

  const READER_THEMES: { id: ReaderThemeId; label: string; bg: string; text: string; isLight: boolean; swatchBorder: string }[] = [
    { id: 'black', label: 'Preto', bg: '#000000', text: '#e5e7eb', isLight: false, swatchBorder: 'rgba(255,255,255,0.22)' },
    { id: 'dark', label: 'Escuro', bg: '#14151b', text: '#e5e7eb', isLight: false, swatchBorder: 'rgba(255,255,255,0.22)' },
    { id: 'sepia', label: 'Sépia', bg: '#f4ecd8', text: '#3b2f1e', isLight: true, swatchBorder: 'rgba(59,47,30,0.28)' },
    { id: 'light', label: 'Claro', bg: '#f8fafc', text: '#1e293b', isLight: true, swatchBorder: 'rgba(15,23,42,0.2)' },
  ];
  const activeReaderTheme = READER_THEMES.find((t) => t.id === readerTheme) || READER_THEMES[0];
  const fontFamilyClass = fontFamily === 'serif' ? 'font-serif' : fontFamily === 'mono' ? 'font-mono' : 'font-sans';
  const effectiveFontSize = Math.round(fontSize * scaleFactor * 10) / 10;

  return (
    <div
      className="app-shell z-50 select-text animate-fade-in transition-colors duration-300"
      style={{
        backgroundColor: activeReaderTheme.bg,
        color: activeReaderTheme.text,
      }}
    >
      {/* 1. Header Control Panel HUD (Independent Fixed Overlay — zero layout shift, subtle gradient + blur) */}
      <header
        aria-hidden={!showHUD}
        className={`app-fixed-header select-none transition-all duration-250 ease-out ${
          showHUD ? 'opacity-100 translate-y-0' : 'opacity-0 -translate-y-3'
        }`}
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 z-0"
          style={{
            height: 'calc(92px + env(safe-area-inset-top))',
            background: `linear-gradient(to bottom, ${activeReaderTheme.bg}57 0%, ${activeReaderTheme.bg}24 52%, transparent 100%)`,
            WebkitBackdropFilter: 'blur(18px) saturate(1.4)',
            backdropFilter: 'blur(18px) saturate(1.4)',
            WebkitMaskImage:
              'linear-gradient(to bottom, black 0%, black 50%, transparent 100%)',
            maskImage:
              'linear-gradient(to bottom, black 0%, black 50%, transparent 100%)',
          }}
        />
        <div className="app-fixed-header-inner px-4 pt-[calc(0.65rem+env(safe-area-inset-top))] pb-3 flex items-center justify-between">
          <div className={`flex items-center gap-4 ${showHUD ? 'app-fixed-header-item' : 'pointer-events-none'}`}>
            <button onClick={onClose} className="p-2 -ml-2 rounded-full hover:bg-white/10 text-gray-400 hover:text-white transition" title="Voltar">
              <ChevronLeft className="w-6 h-6" />
            </button>
            <button
              onClick={() => {
                setShowBookSearch(!showBookSearch);
                setShowMoonOptions(false);
                setShowSideDrawer(null);
                setShowTypographyPanel(false);
                if (showBookSearch) setBookSearchQuery('');
              }}
              className={`p-2 rounded-full hover:bg-white/10 text-gray-400 hover:text-white transition ${showBookSearch ? 'bg-white/10 text-white' : ''}`}
              title="Pesquisar no livro"
            >
              <Search className="w-5 h-5" />
            </button>
          </div>
          <div className={`flex items-center gap-2 ${showHUD ? 'app-fixed-header-item' : 'pointer-events-none'}`}>
            {/* Botão de Lista (Capítulos e Marcadores) */}
            <button
              onClick={() => {
                setShowSideDrawer(showSideDrawer ? null : 'chapters');
                setShowTypographyPanel(false);
                setShowMoonOptions(false);
                setShowBookSearch(false);
              }}
              className={`p-2 rounded-full hover:bg-white/10 text-gray-400 hover:text-white transition ${showSideDrawer ? 'bg-white/15 text-white' : ''}`}
              title="Capítulos e Marcadores"
            >
              <List className="w-5 h-5" />
            </button>

            {/* Botão de Lua (Timer de Leitura e Economia de Bateria) */}
            <div ref={moonMenuRef} className="relative">
              <button
                onClick={() => {
                  setShowMoonOptions((prev) => !prev);
                  setShowSideDrawer(null);
                  setShowTypographyPanel(false);
                  setShowBookSearch(false);
                  setShowVoiceSelector(false);
                }}
                className={`p-2 rounded-full hover:bg-white/10 text-gray-400 hover:text-white transition flex items-center justify-center relative ${
                  showMoonOptions ? 'bg-white/15 text-amber-300' : isBatterySaverActive || sleepTimeLeft !== null ? 'bg-white/10 text-amber-300' : ''
                }`}
                title="Opções Noturnas (Timer / Economia de Bateria)"
              >
                <Moon className="w-5 h-5" />
                {sleepTimeLeft !== null && (
                  <span className="absolute -top-1 -right-1 px-1 bg-amber-500 text-black font-mono font-bold text-[9px] rounded-full">
                    {formatSleepTimer()}
                  </span>
                )}
              </button>
            </div>

            {/* Botão "A" (Tipografia, Fonte e Aparência do Livro) */}
            <button
              onClick={() => {
                setShowTypographyPanel(!showTypographyPanel);
                setShowSideDrawer(null);
                setShowMoonOptions(false);
                setShowBookSearch(false);
              }}
              className={`p-2 rounded-full hover:bg-white/10 text-gray-400 hover:text-white transition flex items-center justify-center ${showTypographyPanel ? 'bg-white/15 text-white' : ''}`}
              title="Fonte e Aparência do Livro"
            >
              <span className="font-serif font-bold text-lg leading-none" style={{ display: 'inline-block', width: '20px', height: '20px' }}>A</span>
            </button>
          </div>
        </div>
      </header>

      {/* Discrete top dictionary bar — appears ONLY on word selection (long-press), never covers reading area */}
      {dictState && !showBookSearch && (
        <div
          role="status"
          aria-live="polite"
          onClick={(e) => e.stopPropagation()}
          className={`fixed left-3 right-3 z-[45] max-w-2xl mx-auto rounded-2xl px-3.5 py-2 shadow-xl backdrop-blur-xl border transition-all duration-200 flex items-center gap-2.5 select-none ${
            showHUD
              ? 'top-[calc(3.85rem+env(safe-area-inset-top))]'
              : 'top-[max(0.6rem,env(safe-area-inset-top))]'
          } ${
            activeReaderTheme.isLight
              ? 'bg-white/92 border-black/10 text-slate-900'
              : 'bg-[#12121a]/92 border-white/12 text-white'
          }`}
        >
          <div className="min-w-0 flex-1 leading-snug">
            {dictState.loading ? (
              <p className="text-[12px] opacity-65 truncate">
                Buscando “{dictState.word}”…
              </p>
            ) : dictState.found && dictState.definition ? (
              <p className="text-[12px] line-clamp-2">
                <span className="font-semibold">{dictState.word}</span>
                {dictState.lemma && (
                  <span className="opacity-55 text-[11px]"> ({dictState.lemma})</span>
                )}
                {dictState.partOfSpeech && (
                  <span className="opacity-60 text-[11px] italic"> · {dictState.partOfSpeech.toLowerCase()}</span>
                )}
                <span className="opacity-85">: {dictState.definition}</span>
              </p>
            ) : (
              <p className="text-[12px] opacity-70 truncate">
                <span className="font-semibold">{dictState.word}</span>: sem definição encontrada.
              </p>
            )}
          </div>
          <button
            type="button"
            aria-label="Fechar dicionário"
            onClick={() => {
              dismissedDictWordRef.current = dictState.word.toLowerCase();
              setDictState(null);
            }}
            className="w-7 h-7 rounded-full flex items-center justify-center opacity-60 hover:opacity-100 transition flex-shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Search overlay inside book (Independent Fixed Overlay) */}
      {showBookSearch && (
        <div
          className={`fixed left-3 right-3 top-[calc(4.6rem+env(safe-area-inset-top))] p-3.5 rounded-3xl liquid-glass border border-black/[0.08] dark:border-white/15 shadow-2xl flex flex-col gap-2 z-30 transition-all duration-200 ${
            showHUD ? 'opacity-100 translate-y-0 pointer-events-auto' : 'opacity-0 -translate-y-2 pointer-events-none'
          }`}
        >
          <div className="flex items-center gap-2">
            <Search className="w-4 h-4 text-gray-400 ml-1 flex-shrink-0" />
            <input
              type="text"
              value={bookSearchQuery}
              onChange={(e) => {
                setBookSearchQuery(e.target.value);
                setCurrentMatchIndex(0);
              }}
              placeholder="Pesquisar palavra ou frase no livro..."
              className="flex-1 bg-transparent border-none text-sm text-white focus:outline-none focus:ring-0 placeholder-gray-500"
              autoFocus
            />
            {bookSearchQuery && (
              <button
                onClick={() => {
                  setBookSearchQuery('');
                  setCurrentMatchIndex(0);
                }}
                className="text-[10px] text-gray-400 px-2 py-1 rounded bg-white/5 hover:text-white"
              >
                Limpar
              </button>
            )}
          </div>

          {searchMatches.length > 0 && (
            <div className="flex flex-col gap-2 mt-1 max-h-52 overflow-y-auto no-scrollbar border-t border-white/10 pt-2">
              <div className="flex justify-between items-center text-[10px] text-amber-300 font-mono px-1">
                <span>{searchMatches.length} ocorrência(s) encontrada(s)</span>
                <div className="flex items-center gap-1">
                  <button
                    disabled={currentMatchIndex === 0}
                    onClick={() => {
                      const nextIdx = Math.max(0, currentMatchIndex - 1);
                      setCurrentMatchIndex(nextIdx);
                      const match = searchMatches[nextIdx];
                      if (match) jumpToPage(match.page);
                    }}
                    className="p-1 rounded bg-white/5 hover:bg-white/10 disabled:opacity-30 text-white"
                    title="Ocorrência anterior"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                  </button>
                  <span>{currentMatchIndex + 1}/{searchMatches.length}</span>
                  <button
                    disabled={currentMatchIndex >= searchMatches.length - 1}
                    onClick={() => {
                      const nextIdx = Math.min(searchMatches.length - 1, currentMatchIndex + 1);
                      setCurrentMatchIndex(nextIdx);
                      const match = searchMatches[nextIdx];
                      if (match) jumpToPage(match.page);
                    }}
                    className="p-1 rounded bg-white/5 hover:bg-white/10 disabled:opacity-30 text-white"
                    title="Próxima ocorrência"
                  >
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {searchMatches.map((match, idx) => (
                <button
                  key={idx}
                  onClick={() => {
                    setCurrentMatchIndex(idx);
                    jumpToPage(match.page);
                  }}
                  className={`w-full text-left p-2.5 rounded-xl text-xs border transition flex flex-col gap-0.5 ${
                    currentPage === match.page && idx === currentMatchIndex
                      ? 'bg-amber-500/20 border-amber-500/40 text-white'
                      : 'bg-white/5 border-white/5 text-gray-300 hover:bg-white/10'
                  }`}
                >
                  <span className="font-mono text-[10px] text-amber-400 font-bold">Página {match.page}</span>
                  <span className="text-gray-300 text-[11px] line-clamp-2 italic">"{match.snippet}"</span>
                </button>
              ))}
            </div>
          )}

          {bookSearchQuery.trim().length >= 2 && searchMatches.length === 0 && (
            <div className="text-xs text-gray-400 py-2 text-center">
              Nenhuma ocorrência encontrada para "{bookSearchQuery}".
            </div>
          )}
        </div>
      )}

      {/* 2. Primary Immersive Reading Stage Content — constant padding so text NEVER jumps */}
      <main
        ref={readerContentRef}
        onClick={() => {
          if (suppressHudToggleRef.current) {
            suppressHudToggleRef.current = false;
            return;
          }
          setShowHUD(!showHUD);
        }}
        onMouseUp={handleTextSelection}
        className={`w-full h-full overflow-y-auto native-scroll no-scrollbar pt-[calc(5rem+env(safe-area-inset-top))] pb-[calc(7.5rem+env(safe-area-inset-bottom))] flex flex-col justify-between cursor-pointer max-w-3xl mx-auto ${fontFamilyClass}`}
        style={{
          fontSize: `${effectiveFontSize}px`,
          lineHeight: lineHeight,
          paddingLeft: `${marginSize}px`,
          paddingRight: `${marginSize}px`,
          textAlign: textAlignment as any,
        }}
      >
        <div className="select-text">
          {renderHighlightedContent()}
        </div>

        <div className="mt-12 text-center select-none flex items-center justify-between border-t border-gray-200 dark:border-white/5 pt-4 text-[10px] font-mono text-gray-500">
          <span>{book.format} eBook Document</span>
          <span>Página {currentPage} de {book.totalPages}</span>
          <span>{Math.round(((currentPage - 1) / (book.totalPages - 1 || 1)) * 100)}% lido</span>
        </div>
      </main>

      {/* Floating page turn chevrons (Independent Fixed Overlays) */}
      <button
        onClick={(e) => {
          e.stopPropagation();
          if (currentPage > 1) jumpToPage(currentPage - 1);
        }}
        disabled={currentPage === 1}
        aria-hidden={!showHUD}
        className={`fixed left-3 top-1/2 -translate-y-1/2 p-3 rounded-full liquid-glass hover:brightness-110 shadow-2xl z-30 transition-all duration-200 active:scale-95 disabled:opacity-20 disabled:pointer-events-none ${
          showHUD ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
        }`}
        title="Página Anterior"
      >
        <ChevronLeft className="w-6 h-6" />
      </button>

      <button
        onClick={(e) => {
          e.stopPropagation();
          if (currentPage < book.totalPages) jumpToPage(currentPage + 1);
        }}
        disabled={currentPage === book.totalPages}
        aria-hidden={!showHUD}
        className={`fixed right-3 top-1/2 -translate-y-1/2 p-3 rounded-full liquid-glass hover:brightness-110 shadow-2xl z-30 transition-all duration-200 active:scale-95 disabled:opacity-20 disabled:pointer-events-none ${
          showHUD ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
        }`}
        title="Próxima Página"
      >
        <ChevronRight className="w-6 h-6" />
      </button>

      {/* Floating Toolbar annotation selector popup */}
      {showAnnotationCreator && (
        <div
          className="fixed z-50 left-1/2 -translate-x-1/2 bottom-36 liquid-glass p-4 rounded-2xl shadow-2xl border border-white/20 animate-scale-up max-w-sm w-[90%]"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex justify-between items-center mb-3">
            <span className="text-[10px] font-bold text-gray-400 uppercase tracking-wider font-mono">Ações de Seleção</span>
            <button onClick={() => setShowAnnotationCreator(false)} className="p-1 rounded-full text-gray-400 hover:bg-white/10 hover:text-white">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          <p className="text-xs text-gray-300 line-clamp-2 bg-white/5 p-2 rounded-lg italic mb-3 select-text">
            "{selectedText}"
          </p>

          <div className="grid grid-cols-3 gap-2 mb-4 mt-2">
            <button
              onClick={handleQuickHighlight}
              className="flex flex-col items-center justify-center gap-1.5 py-2 px-1 rounded-xl bg-yellow-400/10 hover:bg-yellow-400/20 border border-yellow-400/20 hover:border-yellow-400/40 text-gray-200 transition"
              title="Marcar Texto"
            >
              <Highlighter className="w-4 h-4 text-yellow-300" />
              <span className="text-[9px] font-medium leading-none">Marcador</span>
            </button>
            <button
              onClick={handleQuickUnderline}
              className="flex flex-col items-center justify-center gap-1.5 py-2 px-1 rounded-xl bg-blue-400/10 hover:bg-blue-400/20 border border-blue-400/20 hover:border-blue-400/40 text-gray-200 transition"
              title="Sublinhar Texto"
            >
              <Underline className="w-4 h-4 text-blue-300" />
              <span className="text-[9px] font-medium leading-none">Sublinhar</span>
            </button>
            <button
              onClick={handleCopyText}
              className="flex flex-col items-center justify-center gap-1.5 py-2 px-1 rounded-xl bg-purple-400/10 hover:bg-purple-400/20 border border-purple-400/20 hover:border-purple-400/40 text-gray-200 transition"
              title="Copiar Texto"
            >
              <Copy className="w-4 h-4 text-purple-300" />
              <span className="text-[9px] font-medium leading-none">Copiar</span>
            </button>
          </div>

          <div className="border-t border-white/5 my-3 pt-3">
            <span className="text-[9px] font-bold text-gray-500 uppercase tracking-wider font-mono block mb-2">Personalizar Nota ou Cor</span>
            <div className="flex gap-2.5 items-center mb-3">
              <span className="text-[10px] text-gray-400 font-mono">Cor:</span>
              {['yellow', 'blue', 'green', 'pink', 'purple'].map((col) => {
                const bgClass = {
                  yellow: 'bg-yellow-400',
                  blue: 'bg-blue-400',
                  green: 'bg-emerald-400',
                  pink: 'bg-pink-400',
                  purple: 'bg-purple-400',
                }[col as 'yellow' | 'blue' | 'green' | 'pink' | 'purple'];

                return (
                  <button
                    key={col}
                    onClick={() => setActiveHighlightColor(col)}
                    className={`w-6 h-6 rounded-full ${bgClass} border-2 hover:scale-110 transition ${activeHighlightColor === col ? 'border-white ring-2 ring-blue-500/30' : 'border-transparent'}`}
                  />
                );
              })}
            </div>

            <div className="flex gap-2 mb-3">
              {[
                { id: 'highlight' as const, label: 'Marca-texto' },
                { id: 'underline' as const, label: 'Sublinhar' },
                { id: 'strikethrough' as const, label: 'Rachar' },
              ].map((type) => (
                <button
                  key={type.id}
                  onClick={() => setActiveAnnotationType(type.id)}
                  className={`flex-1 py-1 px-2 rounded-lg text-[10px] border transition ${
                    activeAnnotationType === type.id
                      ? 'bg-white/15 border-white/40 text-white'
                      : 'bg-transparent border-white/5 text-gray-400'
                  }`}
                >
                  {type.label}
                </button>
              ))}
            </div>

            <textarea
              value={activeNoteComment}
              onChange={(e) => setActiveNoteComment(e.target.value)}
              placeholder="Adicionar nota pessoal (opcional)..."
              className="w-full text-xs bg-white/5 rounded-lg border border-white/10 p-2 text-white placeholder-gray-500 focus:outline-none focus:border-blue-500 h-16 no-scrollbar mb-3 resize-none"
            />

            <button
              onClick={handleAddAnnotation}
              className="w-full py-2 bg-blue-500 text-white text-xs font-semibold rounded-xl hover:brightness-110 transition"
              style={{ backgroundColor: accentColor }}
            >
              Adicionar com Comentário
            </button>
          </div>
        </div>
      )}

      {/* 3. Bottom Player HUD / TTS controls (Independent Fixed Overlay — zero layout shift) */}
      <footer
        aria-hidden={!showHUD}
        className={`fixed bottom-0 left-0 right-0 liquid-glass border-t border-black/[0.06] dark:border-white/10 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] z-40 flex flex-col gap-2 select-none transition-all duration-250 ease-out ${
          showHUD ? 'opacity-100 translate-y-0 pointer-events-auto' : 'opacity-0 translate-y-3 pointer-events-none'
        }`}
      >
          {ttsErrorMessage && (
            <div className="flex items-center justify-between gap-2 bg-red-500/20 border border-red-500/30 rounded-xl px-3 py-2 text-[11px] text-red-200 mb-2">
              <span className="flex-1 text-left">{ttsErrorMessage}</span>
              <button
                onClick={() => audioActions.play()}
                className="px-2 py-1 rounded-lg bg-red-500/30 hover:bg-red-500/40 text-white text-[10px] font-semibold flex-shrink-0 transition"
              >
                Tentar
              </button>
              <button onClick={() => audioActions.clearError()} className="text-red-400 hover:text-white transition font-mono font-bold">✕</button>
            </div>
          )}

          <div className="flex items-center gap-3 w-full">
            <button
              id="tts-play-button"
              onClick={handlePlayOrPause}
              className="rounded-full text-white shadow-xl hover:scale-105 active:scale-95 transition-all duration-300 relative z-10 flex items-center justify-center w-12 h-12 flex-shrink-0"
              style={{ backgroundColor: accentColor }}
              title={isPlaying ? 'Pausar' : 'Reproduzir'}
            >
              {isPlaying && isTtsConnecting && (
                <span className="absolute inset-0 rounded-full border-2 border-white/60 border-t-transparent animate-spin pointer-events-none" />
              )}
              {isPlaying ? (
                <Pause className="w-5 h-5 fill-current" />
              ) : (
                <Play className="w-5 h-5 fill-current ml-0.5" />
              )}
            </button>

            <div className="flex items-center gap-1.5 flex-shrink-0">
              <div ref={voiceMenuRef} className="relative">
                <button
                  onClick={() => {
                    setShowVoiceSelector((prev) => !prev);
                    setShowMoonOptions(false);
                    setShowSideDrawer(null);
                    setShowTypographyPanel(false);
                  }}
                  className={`p-2 rounded-full hover:bg-white/10 transition flex-shrink-0 flex items-center justify-center ${showVoiceSelector ? 'bg-white/15 text-white' : 'text-gray-400 hover:text-white'}`}
                  title="Mais Opções"
                  aria-expanded={showVoiceSelector}
                >
                  <MoreVertical className="w-5 h-5" />
                </button>
              </div>

              <button
                onClick={() => handleSkipSeconds(-10)}
                className="p-2 rounded-full hover:bg-white/10 text-gray-400 hover:text-white transition flex-shrink-0 flex items-center justify-center"
                title="Retroceder 10s"
              >
                <svg className="w-4 h-4 fill-current" viewBox="0 0 24 24">
                  <path d="M16 5l-10 7 10 7V5z" />
                </svg>
              </button>

              <button
                onClick={() => handleSkipSeconds(10)}
                className="p-2 rounded-full hover:bg-white/10 text-gray-400 hover:text-white transition flex-shrink-0 flex items-center justify-center"
                title="Avançar 10s"
              >
                <svg className="w-4 h-4 fill-current" viewBox="0 0 24 24">
                  <path d="M8 5v14l10-7-10-7z" />
                </svg>
              </button>
            </div>

            <div className="flex-1 flex items-center gap-2 px-1">
              <input
                type="range"
                min={1}
                max={book.totalPages}
                value={currentPage}
                onChange={(e) => jumpToPage(parseInt(e.target.value))}
                className="w-full h-1.5 bg-gray-200 dark:bg-white/10 rounded-full appearance-none cursor-pointer focus:outline-none focus:ring-0"
                style={{
                  background: `linear-gradient(to right, ${accentColor} 0%, ${accentColor} ${((currentPage - 1) / (book.totalPages - 1 || 1)) * 100}%, rgba(255,255,255,0.1) ${((currentPage - 1) / (book.totalPages - 1 || 1)) * 100}%, rgba(255,255,255,0.1) 100%)`,
                }}
              />

              <button
                onClick={toggleBookmark}
                className={`p-1.5 rounded-lg transition-all duration-300 flex-shrink-0 flex items-center justify-center ${
                  bookmarks.includes(currentPage)
                    ? 'text-amber-400 bg-amber-400/20 border border-amber-400/30 shadow-[0_0_8px_rgba(251,191,36,0.3)]'
                    : 'text-gray-400 hover:text-white hover:bg-white/10 border border-transparent'
                }`}
                title={bookmarks.includes(currentPage) ? 'Remover dos marcadores' : 'Adicionar esta página aos marcadores'}
              >
                <Bookmark className={`w-3.5 h-3.5 ${bookmarks.includes(currentPage) ? 'fill-amber-400 text-amber-400' : ''}`} />
              </button>
            </div>
          </div>

          <div className="flex justify-between items-center gap-2 px-2 mt-1 mb-1 text-xs text-gray-400 font-normal">
            <span className="truncate max-w-[200px] sm:max-w-[280px]">{book.title}</span>
            <span className="flex-shrink-0">Pág. {currentPage} de {book.totalPages}</span>
          </div>
      </footer>

      {/* 4. Chapters & Bookmarks floating Liquid Glass panel ("List" button) */}
      {showSideDrawer && (
        <div
          className="fixed inset-0 z-50 bg-transparent animate-fade-in"
          onClick={() => setShowSideDrawer(null)}
        >
          <div
            className="fixed right-3 top-[calc(4.6rem+env(safe-area-inset-top))] bottom-[max(1rem,env(safe-area-inset-bottom))] w-[min(328px,calc(100vw-24px))] rounded-3xl liquid-glass border border-black/10 dark:border-white/15 p-5 shadow-2xl flex flex-col animate-scale-up"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex justify-between items-center mb-4">
              <h4 className="font-display font-semibold text-base text-slate-900 dark:text-white flex items-center gap-2">
                <BookOpen className="w-4 h-4" style={{ color: accentColor }} />
                Sumário
              </h4>
              <button
                onClick={() => setShowSideDrawer(null)}
                className="p-2 -mr-1 rounded-full hover:bg-black/5 dark:hover:bg-white/10 text-slate-500 dark:text-gray-300 transition"
                aria-label="Fechar"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex gap-1 bg-black/5 dark:bg-white/10 rounded-2xl p-1 mb-4 border border-black/5 dark:border-white/10">
              {[
                { id: 'chapters' as const, label: `Capítulos${detectedChapters.length > 0 ? ` (${detectedChapters.length})` : ''}` },
                { id: 'bookmarks' as const, label: `Marcadores${bookmarks.length > 0 ? ` (${bookmarks.length})` : ''}` },
              ].map((tab) => (
                <button
                  key={tab.id}
                  onClick={() => setShowSideDrawer(tab.id)}
                  className={`flex-1 py-2 rounded-xl text-xs font-semibold transition ${
                    showSideDrawer === tab.id
                      ? 'bg-white dark:bg-white/15 text-slate-900 dark:text-white shadow-sm'
                      : 'bg-transparent text-slate-500 dark:text-gray-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="flex-1 overflow-y-auto no-scrollbar pr-0.5 flex flex-col gap-3">
              {showSideDrawer === 'chapters' && (
                <>
                  {detectedChapters.length > 0 && (
                    <div className="flex flex-col gap-1.5">
                      <span className="text-[10px] font-mono uppercase tracking-wider text-slate-500 dark:text-gray-400 px-1">
                        Capítulos detectados
                      </span>
                      {detectedChapters.map((ch, idx) => {
                        const isActiveChapter =
                          currentPage >= ch.page &&
                          (idx === detectedChapters.length - 1 || currentPage < detectedChapters[idx + 1].page);
                        return (
                          <button
                            key={`${ch.page}-${idx}`}
                            onClick={() => {
                              jumpToPage(ch.page);
                              setShowSideDrawer(null);
                            }}
                            className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-2xl text-left border transition ${
                              isActiveChapter
                                ? 'text-white border-transparent shadow-sm'
                                : 'bg-black/[0.04] dark:bg-white/[0.07] hover:bg-black/[0.08] dark:hover:bg-white/[0.12] border-black/5 dark:border-white/10 text-slate-800 dark:text-gray-100'
                            }`}
                            style={isActiveChapter ? { backgroundColor: accentColor } : undefined}
                          >
                            <span className="text-xs font-medium truncate">{ch.title}</span>
                            <span
                              className={`text-[10px] font-mono flex-shrink-0 px-1.5 py-0.5 rounded-lg ${
                                isActiveChapter ? 'bg-white/20 text-white' : 'bg-black/5 dark:bg-white/10 text-slate-500 dark:text-gray-300'
                              }`}
                            >
                              p. {ch.page}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  <div className="flex flex-col gap-2">
                    <span className="text-[10px] font-mono uppercase tracking-wider text-slate-500 dark:text-gray-400 px-1">
                      Ir para página ({book.totalPages})
                    </span>
                    <div className="grid grid-cols-5 gap-1.5">
                      {book.content.map((_, i) => (
                        <button
                          key={i}
                          onClick={() => {
                            jumpToPage(i + 1);
                            setShowSideDrawer(null);
                          }}
                          className={`py-2 rounded-xl text-xs font-mono border transition ${
                            currentPage === i + 1
                              ? 'text-white border-transparent shadow-sm'
                              : 'bg-black/[0.04] dark:bg-white/[0.07] border-black/5 dark:border-white/10 text-slate-700 dark:text-gray-200 hover:bg-black/[0.08] dark:hover:bg-white/[0.12]'
                          }`}
                          style={{
                            backgroundColor: currentPage === i + 1 ? accentColor : undefined,
                          }}
                        >
                          {i + 1}
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              )}

              {showSideDrawer === 'bookmarks' && (
                <div className="flex flex-col gap-2">
                  {[...bookmarks].sort((a, b) => a - b).map((p) => (
                    <div
                      key={p}
                      className="flex items-center justify-between gap-2 p-2.5 rounded-2xl bg-black/[0.04] dark:bg-white/[0.07] hover:bg-black/[0.08] dark:hover:bg-white/[0.12] border border-black/5 dark:border-white/10 transition"
                    >
                      <button
                        onClick={() => {
                          jumpToPage(p);
                          setShowSideDrawer(null);
                        }}
                        className="flex-1 flex items-center gap-2.5 text-left min-w-0"
                      >
                        <Bookmark className="w-4 h-4 text-amber-400 fill-amber-400 flex-shrink-0" />
                        <div className="min-w-0">
                          <span className="text-xs font-semibold text-slate-900 dark:text-white block">Página {p}</span>
                          {book.content[p - 1] && (
                            <span className="text-[11px] text-slate-500 dark:text-gray-400 truncate block">
                              {book.content[p - 1].trim().slice(0, 48)}
                            </span>
                          )}
                        </div>
                      </button>
                      <button
                        onClick={() => setBookmarks((prev) => prev.filter((item) => item !== p))}
                        className="p-1.5 rounded-xl hover:bg-red-500/15 text-slate-400 hover:text-red-400 transition flex-shrink-0"
                        title="Remover marcador"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                  {bookmarks.length === 0 && (
                    <div className="text-center py-10 flex flex-col items-center gap-2">
                      <Bookmark className="w-6 h-6 text-slate-400 dark:text-gray-500 opacity-60" />
                      <p className="text-xs text-slate-500 dark:text-gray-400">
                        Nenhuma página adicionada aos marcadores.
                      </p>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 5. Typography & Book Appearance floating Liquid Glass panel ("A" button) */}
      {showTypographyPanel && (
        <div
          className="fixed inset-0 z-50 bg-transparent animate-fade-in"
          onClick={() => setShowTypographyPanel(false)}
        >
          <div
            className="fixed right-3 top-[calc(4.6rem+env(safe-area-inset-top))] w-[min(328px,calc(100vw-24px))] max-h-[calc(100%-6rem-env(safe-area-inset-top))] overflow-y-auto no-scrollbar rounded-3xl liquid-glass border border-black/10 dark:border-white/15 p-5 shadow-2xl flex flex-col gap-5 animate-scale-up"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex justify-between items-center">
              <h4 className="font-display font-semibold text-base text-slate-900 dark:text-white flex items-center gap-2">
                <span className="font-serif font-bold text-lg leading-none" style={{ color: accentColor }}>Aa</span>
                Aparência
              </h4>
              <button
                onClick={() => setShowTypographyPanel(false)}
                className="p-2 -mr-1 rounded-full hover:bg-black/5 dark:hover:bg-white/10 text-slate-500 dark:text-gray-300 transition"
                aria-label="Fechar"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Cor de fundo do livro */}
            <div>
              <span className="text-[10px] font-mono uppercase tracking-wider text-slate-500 dark:text-gray-400 block mb-2.5">
                Cor de fundo do livro
              </span>
              <div className="grid grid-cols-4 gap-2">
                {READER_THEMES.map((t) => {
                  const selected = readerTheme === t.id;
                  return (
                    <button
                      key={t.id}
                      onClick={() => updateReaderPref('readerTheme', t.id)}
                      className={`flex flex-col items-center gap-1.5 py-2 px-1 rounded-2xl border transition ${
                        selected
                          ? 'bg-black/5 dark:bg-white/10 shadow-sm'
                          : 'bg-transparent border-transparent hover:bg-black/5 dark:hover:bg-white/5'
                      }`}
                      style={selected ? { borderColor: accentColor } : undefined}
                    >
                      <span
                        className="w-9 h-9 rounded-full flex items-center justify-center text-xs font-serif font-bold shadow-inner"
                        style={{
                          backgroundColor: t.bg,
                          color: t.text,
                          border: `1.5px solid ${selected ? accentColor : t.swatchBorder}`,
                        }}
                      >
                        Aa
                      </span>
                      <span className="text-[10px] font-medium text-slate-700 dark:text-gray-200">{t.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Estilo da fonte */}
            <div>
              <span className="text-[10px] font-mono uppercase tracking-wider text-slate-500 dark:text-gray-400 block mb-2">
                Estilo da fonte
              </span>
              <div className="grid grid-cols-3 gap-1.5 bg-black/5 dark:bg-white/10 p-1 rounded-2xl border border-black/5 dark:border-white/10">
                {[
                  { id: 'sans' as const, label: 'Sans', cls: 'font-sans' },
                  { id: 'serif' as const, label: 'Serif', cls: 'font-serif' },
                  { id: 'mono' as const, label: 'Mono', cls: 'font-mono' },
                ].map((f) => {
                  const selected = fontFamily === f.id;
                  return (
                    <button
                      key={f.id}
                      onClick={() => updateReaderPref('fontFamily', f.id)}
                      className={`py-2 rounded-xl text-xs font-semibold transition ${f.cls} ${
                        selected
                          ? 'bg-white dark:bg-white/20 text-slate-900 dark:text-white shadow-sm'
                          : 'text-slate-600 dark:text-gray-300 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      {f.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Tamanho da fonte */}
            <div>
              <div className="flex items-center justify-between mb-2">
                <span className="text-[10px] font-mono uppercase tracking-wider text-slate-500 dark:text-gray-400">
                  Tamanho da fonte
                </span>
                <span className="text-xs font-mono font-semibold text-slate-900 dark:text-white">
                  {fontSize}px
                </span>
              </div>
              <div className="flex items-center gap-2.5">
                <button
                  onClick={() => updateReaderPref('fontSize', Math.max(13, fontSize - 1))}
                  className="px-3 py-1.5 rounded-xl bg-black/5 dark:bg-white/10 hover:bg-black/10 dark:hover:bg-white/15 text-slate-800 dark:text-white text-xs font-semibold transition"
                >
                  A-
                </button>
                <input
                  type="range"
                  min={13}
                  max={26}
                  step={1}
                  value={fontSize}
                  onChange={(e) => updateReaderPref('fontSize', Number(e.target.value))}
                  className="ios-slider flex-1"
                  style={{ accentColor }}
                />
                <button
                  onClick={() => updateReaderPref('fontSize', Math.min(26, fontSize + 1))}
                  className="px-3 py-1.5 rounded-xl bg-black/5 dark:bg-white/10 hover:bg-black/10 dark:hover:bg-white/15 text-slate-800 dark:text-white text-sm font-semibold transition"
                >
                  A+
                </button>
              </div>
            </div>

            {/* Espaçamento entre linhas */}
            <div>
              <span className="text-[10px] font-mono uppercase tracking-wider text-slate-500 dark:text-gray-400 block mb-2">
                Espaçamento entre linhas
              </span>
              <div className="grid grid-cols-3 gap-1.5 bg-black/5 dark:bg-white/10 p-1 rounded-2xl border border-black/5 dark:border-white/10">
                {[
                  { label: 'Compacto', val: 1.35 },
                  { label: 'Normal', val: 1.6 },
                  { label: 'Amplo', val: 1.9 },
                ].map((opt) => {
                  const selected = Math.abs(lineHeight - opt.val) < 0.05;
                  return (
                    <button
                      key={opt.label}
                      onClick={() => updateReaderPref('lineHeight', opt.val)}
                      className={`py-2 rounded-xl text-[11px] font-semibold transition ${
                        selected
                          ? 'bg-white dark:bg-white/20 text-slate-900 dark:text-white shadow-sm'
                          : 'text-slate-600 dark:text-gray-300 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Margens laterais & Alinhamento */}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <span className="text-[10px] font-mono uppercase tracking-wider text-slate-500 dark:text-gray-400 block mb-2">
                  Margens
                </span>
                <div className="grid grid-cols-3 gap-1 bg-black/5 dark:bg-white/10 p-1 rounded-2xl border border-black/5 dark:border-white/10">
                  {[
                    { label: 'P', val: 12 },
                    { label: 'M', val: 18 },
                    { label: 'G', val: 30 },
                  ].map((opt) => {
                    const selected = marginSize === opt.val;
                    return (
                      <button
                        key={opt.label}
                        onClick={() => updateReaderPref('marginSize', opt.val)}
                        className={`py-1.5 rounded-xl text-[11px] font-semibold transition ${
                          selected
                            ? 'bg-white dark:bg-white/20 text-slate-900 dark:text-white shadow-sm'
                            : 'text-slate-600 dark:text-gray-300'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <span className="text-[10px] font-mono uppercase tracking-wider text-slate-500 dark:text-gray-400 block mb-2">
                  Alinhamento
                </span>
                <div className="grid grid-cols-3 gap-1 bg-black/5 dark:bg-white/10 p-1 rounded-2xl border border-black/5 dark:border-white/10">
                  {[
                    { id: 'left' as const, Icon: AlignLeft, title: 'Esquerda' },
                    { id: 'justify' as const, Icon: AlignJustify, title: 'Justificado' },
                    { id: 'center' as const, Icon: AlignCenter, title: 'Centralizado' },
                  ].map(({ id, Icon, title }) => {
                    const selected = textAlignment === id;
                    return (
                      <button
                        key={id}
                        title={title}
                        onClick={() => updateReaderPref('textAlignment', id)}
                        className={`py-1.5 rounded-xl flex items-center justify-center transition ${
                          selected
                            ? 'bg-white dark:bg-white/20 text-slate-900 dark:text-white shadow-sm'
                            : 'text-slate-600 dark:text-gray-300'
                        }`}
                      >
                        <Icon className="w-3.5 h-3.5" />
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Zoom da página */}
            <div className="border-t border-black/10 dark:border-white/10 pt-3.5">
              <div className="flex items-center justify-between mb-2">
                <span className="text-[10px] font-mono uppercase tracking-wider text-slate-500 dark:text-gray-400">
                  Zoom da leitura
                </span>
                <span className="text-xs font-mono font-semibold text-slate-900 dark:text-white">
                  {Math.round(scaleFactor * 100)}%
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => updateReaderPref('scaleFactor', Math.max(0.8, Math.round((scaleFactor - 0.1) * 10) / 10))}
                  className="flex-1 py-1.5 rounded-xl bg-black/5 dark:bg-white/10 hover:bg-black/10 dark:hover:bg-white/15 text-slate-800 dark:text-white text-xs font-semibold transition"
                >
                  A-
                </button>
                <button
                  onClick={() => updateReaderPref('scaleFactor', 1.0)}
                  className="px-3 py-1.5 rounded-xl bg-black/5 dark:bg-white/10 hover:bg-black/10 dark:hover:bg-white/15 text-slate-600 dark:text-gray-300 text-[11px] font-medium transition"
                >
                  100%
                </button>
                <button
                  onClick={() => updateReaderPref('scaleFactor', Math.min(1.25, Math.round((scaleFactor + 0.1) * 10) / 10))}
                  className="flex-1 py-1.5 rounded-xl bg-black/5 dark:bg-white/10 hover:bg-black/10 dark:hover:bg-white/15 text-slate-800 dark:text-white text-xs font-semibold transition"
                >
                  A+
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Floating Night / Sleep Timer Liquid Glass panel ("Moon" button) — rendered at root level for true background blur */}
      {showMoonOptions && (
        <div
          className="fixed inset-0 z-50 bg-transparent animate-fade-in"
          onClick={() => setShowMoonOptions(false)}
        >
          <div
            ref={moonPanelRef}
            onClick={(e) => e.stopPropagation()}
            className="fixed right-3 top-[calc(4.6rem+env(safe-area-inset-top))] z-50 w-[min(300px,calc(100vw-24px))] liquid-glass border border-black/10 dark:border-white/15 rounded-3xl shadow-2xl p-4 flex flex-col gap-3 animate-scale-up"
          >
            <div className="border-b border-black/10 dark:border-white/10 pb-3">
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-xs font-bold flex items-center gap-1.5 text-slate-900 dark:text-white">
                  <Timer className="w-4 h-4 text-amber-400" />
                  Timer de Leitura
                </span>
                <div className="flex items-center gap-1.5">
                  {sleepTimeLeft !== null && (
                    <span className="text-[10px] font-mono bg-amber-400/20 text-amber-500 dark:text-amber-300 px-2 py-0.5 rounded-full border border-amber-400/30">
                      {formatSleepTimer()}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowMoonOptions(false)}
                    className="p-1 rounded-full hover:bg-black/5 dark:hover:bg-white/10 text-slate-500 dark:text-gray-300 transition"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>
              <p className="text-[11px] text-slate-600 dark:text-gray-300/80 mb-2.5">
                Defina o tempo para encerrar a leitura e o áudio automaticamente:
              </p>
              <div className="grid grid-cols-3 gap-1.5">
                {[
                  { label: 'Off', mins: null },
                  { label: '5 min', mins: 5 },
                  { label: '10 min', mins: 10 },
                  { label: '15 min', mins: 15 },
                  { label: '30 min', mins: 30 },
                  { label: '60 min', mins: 60 },
                ].map((opt) => {
                  const isSelected =
                    (opt.mins === null && sleepTimeLeft === null) ||
                    (opt.mins !== null && selectedSleepDuration === opt.mins);
                  return (
                    <button
                      key={opt.label}
                      onClick={() => audioActions.setSleepTimer(opt.mins)}
                      className={`py-1.5 px-2 rounded-xl text-xs font-medium transition ${
                        isSelected
                          ? 'bg-amber-400 text-black font-bold shadow-md'
                          : 'bg-black/5 dark:bg-white/10 hover:bg-black/10 dark:hover:bg-white/15 text-slate-800 dark:text-gray-200 border border-black/5 dark:border-white/10'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <button
                onClick={() => {
                  setShowMoonOptions(false);
                  setIsBatterySaverActive(true);
                }}
                className="w-full flex items-center justify-between p-2.5 rounded-2xl bg-black/5 dark:bg-white/10 hover:bg-black/10 dark:hover:bg-white/15 border border-black/5 dark:border-white/10 transition text-left group"
              >
                <div className="flex items-center gap-2.5">
                  <div className="p-2 rounded-xl bg-emerald-500/15 text-emerald-500 dark:text-emerald-400 group-hover:bg-emerald-500/25 transition">
                    <Moon className="w-4 h-4" />
                  </div>
                  <div className="flex flex-col">
                    <span className="text-xs font-semibold text-slate-900 dark:text-white">Modo Economia de Bateria</span>
                    <span className="text-[10px] text-slate-600 dark:text-gray-300/80">Deixa a tela preta (leitura continua)</span>
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-slate-500 dark:text-gray-400" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Floating Audio Options Liquid Glass panel ("MoreVertical" button) — rendered at root level for true background blur */}
      {showVoiceSelector && (
        <div
          className="fixed inset-0 z-50 bg-transparent animate-fade-in"
          onClick={() => setShowVoiceSelector(false)}
        >
          <div
            ref={voicePanelRef}
            onClick={(e) => e.stopPropagation()}
            className="fixed left-3 bottom-[calc(6.2rem+env(safe-area-inset-bottom))] w-[min(288px,calc(100vw-24px))] rounded-3xl liquid-glass border border-black/10 dark:border-white/15 z-50 shadow-2xl p-4 flex flex-col gap-3 animate-scale-up"
          >
            <div>
              <div className="text-[10px] font-mono text-gray-500 dark:text-gray-400 font-bold uppercase tracking-wider mb-2">Velocidade</div>
              <div className="flex justify-between items-center bg-black/5 dark:bg-white/5 rounded-xl p-1">
                {[0.75, 1.0, 1.25, 1.5, 2.0].map((s) => (
                  <button
                    key={s}
                    onClick={() => audioActions.setSpeed(s)}
                    className={`px-2.5 py-1 rounded-lg text-xs transition ${speechSpeed === s ? 'bg-black/15 dark:bg-white/20 text-slate-900 dark:text-white font-bold' : 'text-gray-600 dark:text-gray-400 hover:text-slate-900 dark:hover:text-white'}`}
                  >
                    {s}x
                  </button>
                ))}
              </div>
            </div>
            <div>
              <div className="flex items-center justify-between text-[10px] font-mono text-gray-500 dark:text-gray-400 font-bold uppercase tracking-wider mb-2">
                <span>Tom (Pitch)</span>
                <span className="text-slate-900 dark:text-white">{speechPitch.toFixed(1)}</span>
              </div>
              <div className="flex justify-between items-center bg-black/5 dark:bg-white/5 rounded-xl p-1">
                {[0.8, 0.9, 1.0, 1.1, 1.2].map((p) => (
                  <button
                    key={p}
                    onClick={() => audioActions.setPitch(p)}
                    className={`px-2.5 py-1 rounded-lg text-xs transition ${Math.abs(speechPitch - p) < 0.05 ? 'bg-black/15 dark:bg-white/20 text-slate-900 dark:text-white font-bold' : 'text-gray-600 dark:text-gray-400 hover:text-slate-900 dark:hover:text-white'}`}
                  >
                    {p.toFixed(1)}
                  </button>
                ))}
              </div>
              {effectiveVoiceUri.includes('Antonio') && Math.abs(speechPitch - 1.0) >= 0.05 && (
                <p className="text-[10px] text-amber-500/90 mt-1.5 leading-snug">
                  A voz Antônio mantém tom natural para evitar cortes de áudio.
                </p>
              )}
            </div>
            <div>
              <div className="text-[10px] font-mono text-gray-500 dark:text-gray-400 font-bold uppercase tracking-wider mb-2">Vozes de Leitura</div>
              <div className="flex flex-col gap-1">
                {neuralVoices.map((nv) => {
                  const uri = `neural:${nv.id}`;
                  const isSelected = effectiveVoiceUri === uri;
                  return (
                    <button
                      key={uri}
                      onClick={() => {
                        audioActions.setVoiceUri(uri);
                        setShowVoiceSelector(false);
                      }}
                      className={`w-full text-left px-3 py-2.5 rounded-xl text-xs transition flex items-center justify-between ${isSelected ? 'text-slate-900 dark:text-white font-medium bg-black/10 dark:bg-white/10' : 'text-gray-600 dark:text-gray-400 hover:text-slate-900 dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/5'}`}
                    >
                      <span className="truncate">{nv.name}</span>
                      {isSelected && <Check className="w-3.5 h-3.5 text-slate-900 dark:text-white flex-shrink-0" />}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Rename Book Modal */}
      {isRenaming && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/45 animate-fade-in" onClick={() => setIsRenaming(false)}>
          <div className="liquid-glass rounded-3xl p-6 w-full max-w-sm border border-black/10 dark:border-white/20 animate-scale-up" onClick={(e) => e.stopPropagation()}>
            <h3 className="font-display font-semibold text-lg text-white mb-2">Editar Metadados</h3>
            <p className="text-xs text-gray-400 mb-4">Atualize o título e o nome do autor do livro.</p>

            <div className="flex flex-col gap-3 mb-5">
              <div>
                <label className="text-[10px] uppercase font-bold tracking-wider text-gray-400 block mb-1">Título</label>
                <input
                  type="text"
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  className="w-full px-4 py-2.5 rounded-xl bg-white/10 border border-white/20 text-white text-base focus:outline-none focus:border-blue-500 animate-scale-up"
                  autoFocus
                />
              </div>

              <div>
                <label className="text-[10px] uppercase font-bold tracking-wider text-gray-400 block mb-1">Autor</label>
                <input
                  type="text"
                  value={newAuthor}
                  onChange={(e) => setNewAuthor(e.target.value)}
                  className="w-full px-4 py-2.5 rounded-xl bg-white/10 border border-white/20 text-white text-base focus:outline-none focus:border-blue-500 animate-scale-up"
                />
              </div>
            </div>

            <div className="flex gap-2 justify-end">
              <button
                onClick={() => setIsRenaming(false)}
                className="px-4 py-2 rounded-xl text-xs bg-white/5 text-gray-300 hover:bg-white/10 transition"
              >
                Cancelar
              </button>
              <button
                onClick={() => {
                  if (newTitle.trim() && onRenameBook) {
                    onRenameBook(book.id, newTitle.trim(), newAuthor.trim());
                    setIsRenaming(false);
                  }
                }}
                className="px-4 py-2 rounded-xl text-xs text-white font-medium hover:brightness-110 transition"
                style={{ backgroundColor: accentColor }}
              >
                Confirmar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modo Economia de Bateria */}
      {isBatterySaverActive && (
        <div
          onClick={() => setIsBatterySaverActive(false)}
          className="fixed inset-0 z-[100] bg-black flex flex-col items-center justify-center p-6 cursor-pointer select-none text-center animate-fade-in"
        >
          <div className="flex flex-col items-center gap-3 opacity-30 hover:opacity-100 transition duration-500">
            <Moon className="w-10 h-10 text-amber-300 animate-pulse" />
            <span className="text-sm font-mono text-gray-400 font-medium">
              Modo Economia de Bateria Ativo
            </span>
            <span className="text-xs text-gray-500 max-w-xs">
              {isPlaying ? 'A leitura continua normalmente em segundo plano.' : 'A leitura está pausada.'}
            </span>
            <span className="text-[10px] text-gray-600 border border-white/10 px-3 py-1 rounded-full mt-2">
              Toque em qualquer lugar da tela para sair
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
