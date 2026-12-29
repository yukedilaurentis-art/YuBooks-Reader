import React, { useEffect, useRef } from 'react';
import { Pause, Play, X } from 'lucide-react';
import { Book } from '../types';
import {
  useAudioPlayerActions,
  useAudioPlayerState,
} from '../contexts/AudioPlayerContext';

interface MiniPlayerProps {
  accentColor: string;
  isVisible: boolean;
  onOpenBook: (book: Book) => void;
}

const MiniPlayer = React.memo(function MiniPlayer({
  accentColor,
  isVisible,
  onOpenBook,
}: MiniPlayerProps) {
  const {
    activeAudioBook,
    isPlaying,
    isTtsConnecting,
    ttsErrorMessage,
    currentPage,
    progress,
  } = useAudioPlayerState();
  const { togglePlayPause, clearError } = useAudioPlayerActions();

  const barRef = useRef<HTMLDivElement>(null);
  const shouldShow = Boolean(activeAudioBook && isVisible);

  useEffect(() => {
    const updateOffset = () => {
      if (!shouldShow || !barRef.current) {
        document.documentElement.style.setProperty('--miniplayer-offset', '0px');
        return;
      }
      const height = Math.round(barRef.current.getBoundingClientRect().height);
      document.documentElement.style.setProperty(
        '--miniplayer-offset',
        height > 0 ? `${height + 8}px` : '0px'
      );
    };

    updateOffset();
    if (!shouldShow || !barRef.current) {
      return () => {
        document.documentElement.style.setProperty('--miniplayer-offset', '0px');
      };
    }

    const observer = new ResizeObserver(updateOffset);
    observer.observe(barRef.current);
    return () => {
      observer.disconnect();
      document.documentElement.style.setProperty('--miniplayer-offset', '0px');
    };
  }, [shouldShow]);

  if (!shouldShow || !activeAudioBook) return null;

  const clampedProgress = Math.max(0, Math.min(100, Number.isFinite(progress) ? progress : activeAudioBook.progress || 0));

  return (
    <div
      className="fixed bottom-[calc(max(0.9rem,env(safe-area-inset-bottom))+var(--nav-height,60px)+8px)] left-0 right-0 z-[44] pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] flex flex-col items-center justify-center gap-1.5 pointer-events-none select-none"
    >
      {ttsErrorMessage && (
        <div className="pointer-events-auto liquid-glass rounded-2xl px-3 py-1.5 flex items-center gap-2 w-full max-w-[var(--bottom-bar-max-width,340px)] border border-red-500/35 bg-red-500/15 text-red-700 dark:text-red-200 text-[11px]">
          <span className="flex-1 truncate">{ttsErrorMessage}</span>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              clearError();
            }}
            className="p-0.5 rounded-full hover:bg-black/10 dark:hover:bg-white/10 flex-shrink-0"
            aria-label="Fechar aviso"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
      <div
        ref={barRef}
        className="pointer-events-auto liquid-glass relative overflow-hidden rounded-full px-1.5 h-[48px] flex items-center gap-2.5 w-full max-w-[var(--bottom-bar-max-width,340px)]"
      >
        {/* Cover + Title + thin progress bar (tap to reopen reader) */}
        <button
          type="button"
          onClick={() => onOpenBook({ ...activeAudioBook, currentPage })}
          className="flex items-center gap-2.5 flex-1 min-w-0 text-left focus:outline-none h-full"
          title={`Abrir ${activeAudioBook.title}`}
        >
          <div className="relative w-8 h-8 rounded-full overflow-hidden flex-shrink-0 shadow-sm flex items-center justify-center bg-black/10 dark:bg-white/10">
            {activeAudioBook.coverImage ? (
              <img
                src={activeAudioBook.coverImage}
                alt={activeAudioBook.title}
                loading="lazy"
                decoding="async"
                className="w-full h-full object-cover"
                referrerPolicy="no-referrer"
              />
            ) : (
              <>
                <div
                  className={`absolute inset-0 bg-gradient-to-br ${activeAudioBook.coverColor} opacity-90`}
                />
                <span className="relative z-10 text-sm leading-none select-none">
                  {activeAudioBook.coverEmoji}
                </span>
              </>
            )}
          </div>

          <div className="min-w-0 flex-1 flex flex-col justify-center gap-1">
            <p className="text-[11px] font-semibold text-gray-900 dark:text-white truncate leading-none">
              {activeAudioBook.title}
            </p>
            <div className="w-full h-[2px] rounded-full bg-black/10 dark:bg-white/15 overflow-hidden">
              <div
                className="h-full rounded-full transition-all duration-300"
                style={{ width: `${clampedProgress}%`, backgroundColor: accentColor }}
              />
            </div>
          </div>
        </button>

        {/* Play / Pause Button */}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            togglePlayPause();
          }}
          className="relative w-8 h-8 rounded-full text-white flex items-center justify-center flex-shrink-0 shadow-sm active:scale-95 transition"
          style={{ backgroundColor: accentColor }}
          title={isPlaying ? 'Pausar leitura' : 'Retomar leitura'}
        >
          {isPlaying && isTtsConnecting && (
            <span className="absolute inset-0 rounded-full border-2 border-white/60 border-t-transparent animate-spin pointer-events-none" />
          )}
          {isPlaying ? (
            <Pause className="w-3.5 h-3.5 fill-current" />
          ) : (
            <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
          )}
        </button>
      </div>
    </div>
  );
});

export default MiniPlayer;
