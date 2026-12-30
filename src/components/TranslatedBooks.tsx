import React, { useEffect, useRef, useState } from 'react';
import {
  Languages,
  Download,
  BookPlus,
  Check,
  Trash2,
  BookOpen,
  Loader2,
  X,
  FolderOpen,
  Library as LibraryIcon,
  ChevronRight,
} from 'lucide-react';
import { Book, TranslatedBook, TRANSLATION_LANGUAGES } from '../types';
import { parseBookFile } from '../utils/bookParser';
import {
  exportTranslatedBook,
  ExportFormat,
  getExportOptionsForBook,
} from '../utils/bookExporter';

interface TranslationJobState {
  bookId: string;
  translatedBookId: string;
  title: string;
  targetLanguage: string;
  completedPages: number;
  totalPages: number;
  error?: string | null;
}

interface TranslatedBooksProps {
  translatedBooks: TranslatedBook[];
  libraryBooks: Book[];
  translationJob: TranslationJobState | null;
  accentColor: string;
  onOpenBook: (book: Book) => void;
  onAddToLibrary: (book: TranslatedBook) => void;
  onDeleteTranslatedBook: (id: string) => void;
  onStartTranslateBook: (book: Book, langCode: string, langLabel: string) => void;
  onCancelTranslation: () => void;
}

// Download uses real EPUB/PDF/TXT exporter preserving cover & structure

const TranslatedBooks = React.memo(function TranslatedBooks({
  translatedBooks,
  libraryBooks,
  translationJob,
  accentColor,
  onOpenBook,
  onAddToLibrary,
  onDeleteTranslatedBook,
  onStartTranslateBook,
  onCancelTranslation,
}: TranslatedBooksProps) {
  const [pendingBook, setPendingBook] = useState<Book | null>(null);
  const [selectedLang, setSelectedLang] = useState(TRANSLATION_LANGUAGES[0]);
  const [isParsingFile, setIsParsingFile] = useState(false);
  const [parseStatus, setParseStatus] = useState('');
  const [parseError, setParseError] = useState<string | null>(null);
  const [sourcePickerMode, setSourcePickerMode] = useState<'closed' | 'options' | 'library'>('closed');
  const scrollContainerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleScrollTop = (event: Event) => {
      const customEvent = event as CustomEvent<{ tab?: string }>;
      if (customEvent.detail?.tab === 'translated') {
        scrollContainerRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
      }
    };
    window.addEventListener('yubooks:scroll-top', handleScrollTop);
    return () => window.removeEventListener('yubooks:scroll-top', handleScrollTop);
  }, []);
  const [exportMenuBookId, setExportMenuBookId] = useState<string | null>(null);
  const [exportingBookId, setExportingBookId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleExport = async (book: TranslatedBook, format: ExportFormat) => {
    setExportMenuBookId(null);
    setExportingBookId(book.id);
    try {
      await exportTranslatedBook(book, format);
    } catch (err) {
      console.error('Export error:', err);
      setParseError('Erro ao gerar arquivo para download.');
    } finally {
      setExportingBookId(null);
    }
  };

  const handleOpenSourceOptions = () => {
    setParseError(null);
    setSourcePickerMode('options');
  };

  const handleOpenFilePicker = () => {
    setParseError(null);
    setSourcePickerMode('closed');
    fileInputRef.current?.click();
  };

  const handleSelectLibraryBook = (book: Book) => {
    setParseError(null);
    setSourcePickerMode('closed');
    setPendingBook(book);
  };

  const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setIsParsingFile(true);
    setParseError(null);
    setParseStatus(file.name);

    try {
      const parsedBook = await parseBookFile(file, (msg) => setParseStatus(msg));
      setPendingBook(parsedBook);
    } catch (err: any) {
      setParseError(err?.message || 'Erro ao ler arquivo');
    } finally {
      setIsParsingFile(false);
      setParseStatus('');
      e.target.value = '';
    }
  };

  const handleConfirmTranslate = () => {
    if (!pendingBook) return;
    const bookToTranslate = pendingBook;
    setPendingBook(null);
    onStartTranslateBook(bookToTranslate, selectedLang.code, selectedLang.label);
  };

  return (
    <div
      ref={scrollContainerRef}
      className="w-full flex-1 overflow-y-auto native-scroll no-scrollbar px-4 md:px-8 pt-[calc(0.9rem+env(safe-area-inset-top))] max-w-5xl mx-auto pb-[calc(var(--nav-height,60px)+var(--miniplayer-offset,0px)+48px+env(safe-area-inset-bottom))]"
    >
      {/* Hidden File Input */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".pdf,.epub,.mobi,.azw3,.txt,.md,.docx"
        className="hidden"
        onChange={handleFileSelected}
      />

      {/* Header (top-right button removed — options appear only after selecting a file) */}
      <div className="flex items-center mb-6 gap-2.5">
        <div
          className="w-9 h-9 rounded-2xl flex items-center justify-center flex-shrink-0"
          style={{ backgroundColor: `${accentColor}20`, color: accentColor }}
        >
          <Languages className="w-5 h-5" />
        </div>
        <h2 className="font-display font-bold text-2xl text-gray-900 dark:text-white tracking-tight">
          Traduzir
        </h2>
      </div>

      {/* Book Selector */}
      {!pendingBook && translatedBooks.length > 0 && (
        <button
          type="button"
          disabled={isParsingFile}
          onClick={handleOpenSourceOptions}
          className="w-full mb-5 flex items-center justify-center gap-2 py-3 px-4 rounded-2xl text-xs font-semibold text-white active:scale-[0.99] transition shadow-md disabled:opacity-60"
          style={{ backgroundColor: accentColor }}
        >
          {isParsingFile ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin flex-shrink-0" />
              <span className="truncate">{parseStatus || 'Lendo...'}</span>
            </>
          ) : (
            <>
              <BookPlus className="w-4 h-4 flex-shrink-0" />
              <span>Selecionar livro</span>
            </>
          )}
        </button>
      )}

      {parseError && (
        <p className="text-xs text-red-500 dark:text-red-400 text-center mb-4 truncate">
          {parseError}
        </p>
      )}

      {/* Language & Start Panel — appears ONLY after selecting a file */}
      {pendingBook && (
        <div className="liquid-glass rounded-3xl p-4 border border-black/[0.08] dark:border-white/10 mb-6 flex flex-col gap-3.5 shadow-lg">
          <div className="flex items-center gap-3">
            <div className="relative w-11 h-15 rounded-xl overflow-hidden flex-shrink-0 flex items-center justify-center bg-black/[0.04] dark:bg-white/5 shadow-sm">
              {pendingBook.coverImage ? (
                <img
                  src={pendingBook.coverImage}
                  alt={pendingBook.title}
                  className="w-full h-full object-cover"
                  referrerPolicy="no-referrer"
                />
              ) : (
                <>
                  <div className={`absolute inset-0 bg-gradient-to-br ${pendingBook.coverColor} opacity-90`} />
                  <span className="relative z-10 text-xl">{pendingBook.coverEmoji}</span>
                </>
              )}
            </div>
            <div className="min-w-0 flex-1">
              <p className="font-display font-bold text-sm text-gray-900 dark:text-white truncate">
                {pendingBook.title}
              </p>
              <p className="text-xs text-gray-500 dark:text-gray-400 truncate mt-0.5">
                {pendingBook.format} • {pendingBook.totalPages} pág.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setPendingBook(null)}
              className="p-2 rounded-full bg-black/[0.05] dark:bg-white/10 text-gray-500 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white transition"
              title="Cancelar"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {TRANSLATION_LANGUAGES.map((lang) => {
              const active = selectedLang.code === lang.code;
              return (
                <button
                  key={lang.code}
                  type="button"
                  onClick={() => setSelectedLang(lang)}
                  className={`px-3 py-1.5 rounded-full text-xs font-medium transition ${
                    active
                      ? 'text-white shadow-sm'
                      : 'bg-black/[0.05] dark:bg-white/5 text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white border border-black/[0.08] dark:border-white/10'
                  }`}
                  style={active ? { backgroundColor: accentColor } : undefined}
                >
                  {lang.label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={handleConfirmTranslate}
            className="w-full py-2.5 px-4 rounded-2xl text-xs font-semibold text-white flex items-center justify-center gap-2 active:scale-[0.99] transition shadow-md"
            style={{ backgroundColor: accentColor }}
          >
            <Languages className="w-4 h-4" />
            <span>Traduzir para {selectedLang.label}</span>
          </button>
        </div>
      )}

      {/* Active Parsing Status when list is empty */}
      {isParsingFile && translatedBooks.length === 0 && (
        <div className="liquid-glass rounded-3xl p-4 border border-black/[0.08] dark:border-white/10 mb-5 flex items-center gap-3">
          <Loader2 className="w-5 h-5 flex-shrink-0 animate-spin" style={{ color: accentColor }} />
          <p className="text-sm font-medium text-gray-900 dark:text-white truncate">
            {parseStatus || 'Lendo arquivo...'}
          </p>
        </div>
      )}

      {/* Active Translation Progress */}
      {translationJob && (
        <div className="liquid-glass rounded-3xl p-4 border border-black/[0.08] dark:border-white/10 mb-5 flex items-center gap-3">
          <Loader2
            className={`w-5 h-5 flex-shrink-0 ${translationJob.error ? 'hidden' : 'animate-spin'}`}
            style={{ color: accentColor }}
          />
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm font-semibold text-gray-900 dark:text-white truncate">
                {translationJob.title}
              </p>
              <span className="text-[11px] font-mono text-gray-500 dark:text-gray-400 flex-shrink-0">
                {translationJob.completedPages}/{translationJob.totalPages}
              </span>
            </div>
            {translationJob.error ? (
              <p className="text-xs text-red-500 dark:text-red-400 mt-1 truncate">{translationJob.error}</p>
            ) : (
              <div className="w-full h-1.5 bg-black/10 dark:bg-white/10 rounded-full overflow-hidden mt-2">
                <div
                  className="h-full rounded-full transition-all duration-300"
                  style={{
                    width: `${Math.round(
                      (translationJob.completedPages / Math.max(1, translationJob.totalPages)) * 100
                    )}%`,
                    backgroundColor: accentColor,
                  }}
                />
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={onCancelTranslation}
            className="p-2 rounded-full bg-black/[0.05] dark:bg-white/5 hover:bg-black/10 dark:hover:bg-white/15 text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white transition flex-shrink-0"
            title="Parar"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Translated Books List */}
      {translatedBooks.length === 0 && !translationJob && !isParsingFile && !pendingBook ? (
        <div className="liquid-glass rounded-3xl border border-black/[0.08] dark:border-white/10 py-14 px-6 flex flex-col items-center justify-center text-center gap-4">
          <Languages className="w-10 h-10 text-gray-400 dark:text-gray-500/60" />
          <p className="text-sm font-medium text-gray-500 dark:text-gray-400">Nenhum livro traduzido</p>
          <button
            type="button"
            onClick={handleOpenSourceOptions}
            className="px-4 py-2.5 rounded-full text-xs font-semibold text-white flex items-center gap-2 active:scale-95 transition shadow-md"
            style={{ backgroundColor: accentColor }}
          >
            <BookPlus className="w-4 h-4" />
            <span>Selecionar livro</span>
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {translatedBooks.map((book) => {
            const isAdded = Boolean(
              book.addedToLibrary || libraryBooks.some((b) => b.id === book.id)
            );

            return (
              <div
                key={book.id}
                className="liquid-glass rounded-3xl p-4 border border-black/[0.08] dark:border-white/10 flex flex-col gap-3 shadow-lg"
              >
                <div className="flex items-start gap-3.5">
                  <button
                    type="button"
                    onClick={() => onOpenBook(book)}
                    className="relative w-14 h-20 rounded-xl overflow-hidden flex-shrink-0 shadow-md flex items-center justify-center bg-black/[0.04] dark:bg-white/5 active:scale-95 transition"
                  >
                    {book.coverImage ? (
                      <img
                        src={book.coverImage}
                        alt={book.title}
                        loading="lazy"
                        className="w-full h-full object-cover"
                        referrerPolicy="no-referrer"
                      />
                    ) : (
                      <>
                        <div className={`absolute inset-0 bg-gradient-to-br ${book.coverColor} opacity-90`} />
                        <span className="relative z-10 text-2xl select-none">{book.coverEmoji}</span>
                      </>
                    )}
                    <span
                      className="absolute bottom-1 right-1 px-1.5 py-0.5 rounded-md text-[9px] font-mono font-bold text-white shadow"
                      style={{ backgroundColor: accentColor }}
                    >
                      {book.targetLangCode}
                    </span>
                  </button>

                  <div className="min-w-0 flex-1">
                    <button
                      type="button"
                      onClick={() => onOpenBook(book)}
                      className="text-left w-full"
                    >
                      <h3 className="font-display font-bold text-base text-gray-900 dark:text-white leading-snug line-clamp-2">
                        {book.title}
                      </h3>
                    </button>
                    <p className="text-xs text-gray-500 dark:text-gray-400 truncate mt-0.5">
                      {book.author || 'Autor Desconhecido'}
                    </p>
                    <div className="flex items-center gap-2 mt-2 text-[11px] font-mono text-gray-500 dark:text-gray-400">
                      <span>{book.targetLanguage}</span>
                      <span>•</span>
                      <span>
                        {book.translatedPagesCount}/{book.totalPages} pág.
                      </span>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => onDeleteTranslatedBook(book.id)}
                    className="p-2 rounded-full hover:bg-red-500/15 text-gray-400 dark:text-gray-500 hover:text-red-500 dark:hover:text-red-400 transition flex-shrink-0"
                    title="Excluir"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>

                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => onOpenBook(book)}
                    className="flex-1 py-2 px-3 rounded-xl text-xs font-semibold text-white flex items-center justify-center gap-1.5 active:scale-95 transition"
                    style={{ backgroundColor: accentColor }}
                  >
                    <BookOpen className="w-3.5 h-3.5" />
                    <span>Abrir</span>
                  </button>

                  <div className="relative flex-1">
                    <button
                      type="button"
                      disabled={exportingBookId === book.id}
                      onClick={() => {
                        const options = getExportOptionsForBook(book);
                        if (options.length === 1) {
                          void handleExport(book, options[0]);
                        } else {
                          setExportMenuBookId((prev) => (prev === book.id ? null : book.id));
                        }
                      }}
                      className="w-full py-2 px-3 rounded-xl text-xs font-semibold bg-black/[0.05] dark:bg-white/10 hover:bg-black/10 dark:hover:bg-white/15 text-gray-900 dark:text-white border border-black/[0.08] dark:border-white/10 flex items-center justify-center gap-1.5 active:scale-95 transition disabled:opacity-60"
                    >
                      {exportingBookId === book.id ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Download className="w-3.5 h-3.5" />
                      )}
                      <span>Baixar</span>
                    </button>

                    {exportMenuBookId === book.id && (
                      <div className="absolute bottom-full left-0 right-0 mb-1.5 z-30 liquid-glass-premium rounded-2xl border border-black/10 dark:border-white/15 shadow-xl overflow-hidden divide-y divide-black/[0.06] dark:divide-white/10">
                        {getExportOptionsForBook(book).map((fmt) => (
                          <button
                            key={fmt}
                            type="button"
                            onClick={() => void handleExport(book, fmt)}
                            className="w-full py-2 px-3 text-xs font-semibold text-gray-900 dark:text-white hover:bg-black/[0.06] dark:hover:bg-white/10 transition text-center"
                          >
                            {fmt}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => !isAdded && onAddToLibrary(book)}
                    disabled={isAdded}
                    className={`flex-1 py-2 px-3 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 active:scale-95 transition border ${
                      isAdded
                        ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/30 cursor-default'
                        : 'bg-black/[0.05] dark:bg-white/10 hover:bg-black/10 dark:hover:bg-white/15 text-gray-900 dark:text-white border-black/[0.08] dark:border-white/10'
                    }`}
                  >
                    {isAdded ? (
                      <>
                        <Check className="w-3.5 h-3.5" />
                        <span>Salvo</span>
                      </>
                    ) : (
                      <>
                        <BookPlus className="w-3.5 h-3.5" />
                        <span>Biblioteca</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Book Source Selection Modal (Library vs Device Files) */}
      {sourcePickerMode !== 'closed' && (
        <div
          className="fixed inset-0 z-[90] flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-sm px-3 pt-[max(1rem,env(safe-area-inset-top))] pb-[calc(var(--nav-height,60px)+var(--miniplayer-offset,0px)+max(1.15rem,env(safe-area-inset-bottom))+16px)] sm:p-4"
          onClick={() => setSourcePickerMode('closed')}
        >
          <div
            className="w-full max-w-md max-h-[calc(100dvh-var(--nav-height,60px)-var(--miniplayer-offset,0px)-env(safe-area-inset-top)-env(safe-area-inset-bottom)-3rem)] overflow-y-auto native-scroll no-scrollbar liquid-glass-premium rounded-[2rem] sm:rounded-3xl border border-black/10 dark:border-white/15 p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2 mb-4">
              <h3 className="font-display font-bold text-base text-gray-900 dark:text-white">
                {sourcePickerMode === 'library' ? 'Livros da biblioteca' : 'Selecionar livro'}
              </h3>
              <button
                type="button"
                onClick={() => setSourcePickerMode('closed')}
                aria-label="Fechar"
                className="w-9 h-9 rounded-full bg-black/[0.05] dark:bg-white/10 text-gray-500 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white flex items-center justify-center transition"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {sourcePickerMode === 'options' ? (
              <div className="flex flex-col gap-2.5">
                <button
                  type="button"
                  onClick={() => setSourcePickerMode('library')}
                  className="w-full min-h-[56px] px-4 py-3 rounded-2xl bg-black/[0.04] dark:bg-white/[0.07] hover:bg-black/[0.08] dark:hover:bg-white/12 border border-black/[0.08] dark:border-white/10 flex items-center justify-between gap-3 text-left transition active:scale-[0.99]"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      className="w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0"
                      style={{ backgroundColor: `${accentColor}20`, color: accentColor }}
                    >
                      <LibraryIcon className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-gray-900 dark:text-white truncate">
                        Selecionar da biblioteca
                      </p>
                      <p className="text-xs text-gray-500 dark:text-gray-400 truncate">
                        {libraryBooks.length === 0
                          ? 'Nenhum livro salvo'
                          : `${libraryBooks.length} ${libraryBooks.length === 1 ? 'livro disponível' : 'livros disponíveis'}`}
                      </p>
                    </div>
                  </div>
                  <ChevronRight className="w-4 h-4 text-gray-400 flex-shrink-0" />
                </button>

                <button
                  type="button"
                  onClick={handleOpenFilePicker}
                  className="w-full min-h-[56px] px-4 py-3 rounded-2xl bg-black/[0.04] dark:bg-white/[0.07] hover:bg-black/[0.08] dark:hover:bg-white/12 border border-black/[0.08] dark:border-white/10 flex items-center justify-between gap-3 text-left transition active:scale-[0.99]"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      className="w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0"
                      style={{ backgroundColor: `${accentColor}20`, color: accentColor }}
                    >
                      <FolderOpen className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-gray-900 dark:text-white truncate">
                        Selecionar dos arquivos do dispositivo
                      </p>
                      <p className="text-xs text-gray-500 dark:text-gray-400 truncate">
                        PDF, EPUB, MOBI, TXT ou DOCX
                      </p>
                    </div>
                  </div>
                  <ChevronRight className="w-4 h-4 text-gray-400 flex-shrink-0" />
                </button>
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                {libraryBooks.length === 0 ? (
                  <div className="py-8 text-center">
                    <p className="text-sm text-gray-500 dark:text-gray-400 mb-4">
                      Sua biblioteca ainda não possui livros salvos.
                    </p>
                    <button
                      type="button"
                      onClick={handleOpenFilePicker}
                      className="px-4 py-2.5 rounded-xl text-xs font-semibold text-white inline-flex items-center gap-2 transition"
                      style={{ backgroundColor: accentColor }}
                    >
                      <FolderOpen className="w-4 h-4" />
                      <span>Selecionar dos arquivos do dispositivo</span>
                    </button>
                  </div>
                ) : (
                  <div className="max-h-72 overflow-y-auto native-scroll no-scrollbar flex flex-col gap-2 pr-0.5">
                    {libraryBooks.map((book) => (
                      <button
                        key={book.id}
                        type="button"
                        onClick={() => handleSelectLibraryBook(book)}
                        className="w-full p-2.5 rounded-2xl bg-black/[0.04] dark:bg-white/[0.06] hover:bg-black/[0.08] dark:hover:bg-white/12 border border-black/[0.06] dark:border-white/10 flex items-center gap-3 text-left transition active:scale-[0.99]"
                      >
                        <div className="relative w-10 h-14 rounded-xl overflow-hidden flex-shrink-0 flex items-center justify-center bg-black/[0.04] dark:bg-white/5">
                          {book.coverImage ? (
                            <img
                              src={book.coverImage}
                              alt={book.title}
                              className="w-full h-full object-cover"
                              referrerPolicy="no-referrer"
                            />
                          ) : (
                            <>
                              <div className={`absolute inset-0 bg-gradient-to-br ${book.coverColor} opacity-90`} />
                              <span className="relative z-10 text-base">{book.coverEmoji}</span>
                            </>
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-semibold text-gray-900 dark:text-white truncate">
                            {book.title}
                          </p>
                          <p className="text-xs text-gray-500 dark:text-gray-400 truncate">
                            {book.author || 'Autor Desconhecido'} · {book.format} · {book.totalPages} pág.
                          </p>
                        </div>
                      </button>
                    ))}
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => setSourcePickerMode('options')}
                  className="mt-2 w-full py-2.5 rounded-xl bg-black/[0.05] dark:bg-white/10 text-xs font-medium text-gray-700 dark:text-gray-200 hover:bg-black/10 dark:hover:bg-white/15 transition"
                >
                  Voltar
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
});

export default TranslatedBooks;
