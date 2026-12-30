import React, { startTransition } from 'react';
import { Home, Search, Languages, Settings } from 'lucide-react';

export type AppTab = 'library' | 'search' | 'translated' | 'settings';

export interface NavItem<T extends string = string> {
  id: T;
  label: string;
  icon: typeof Home;
}

export const NAV_ITEMS: NavItem<AppTab>[] = [
  { id: 'library', label: 'Biblioteca', icon: Home },
  { id: 'search', label: 'Explorar', icon: Search },
  { id: 'translated', label: 'Traduzir', icon: Languages },
  { id: 'settings', label: 'Configurações', icon: Settings },
];

interface BottomNavProps<T extends string = string> {
  items: NavItem<T>[];
  activeTab: T;
  onChangeTab: (id: T) => void;
  accentColor?: string;
}

function BottomNavInner<T extends string>({
  items,
  activeTab,
  onChangeTab,
  accentColor,
}: BottomNavProps<T>) {
  const count = Math.max(1, items.length);
  const activeIndex = Math.max(
    0,
    items.findIndex((i) => i.id === activeTab)
  );

  const handleNavClick = (id: T) => {
    if (id === activeTab) {
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('yubooks:scroll-top', { detail: { tab: id } }));
      }
      return;
    }
    startTransition(() => {
      onChangeTab(id);
    });
  };

  const pillAccentStyle = accentColor
    ? {
        backgroundColor: `${accentColor}26`,
        borderColor: `${accentColor}45`,
        boxShadow: `0 2px 10px ${accentColor}22, inset 0 0.5px 0 rgba(255, 255, 255, 0.22)`,
      }
    : undefined;

  return (
    <div className="fixed bottom-[max(0.9rem,env(safe-area-inset-bottom))] left-0 right-0 z-[45] pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] flex items-center justify-center pointer-events-none select-none">
      <nav
        aria-label="Navegação principal"
        className="pointer-events-auto liquid-glass-nav rounded-full p-1.5 relative grid items-center w-full max-w-[var(--bottom-bar-max-width,340px)]"
        style={{
          gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))`,
        }}
      >
        {/* Pílula deslizante da aba selecionada */}
        <div
          aria-hidden="true"
          className="liquid-glass-pill absolute top-1.5 bottom-1.5 left-1.5 rounded-full pointer-events-none"
          style={{
            width: `calc((100% - 12px) / ${count})`,
            transform: `translateX(${activeIndex * 100}%)`,
            ...pillAccentStyle,
          }}
        />

        {items.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => handleNavClick(item.id)}
              aria-label={item.label}
              aria-current={active ? 'page' : undefined}
              className={`relative z-10 h-12 min-h-[48px] rounded-full flex items-center justify-center transition-all duration-200 active:scale-95 ${
                active
                  ? 'text-neutral-950 dark:text-white'
                  : 'text-neutral-600/85 dark:text-neutral-300/65 hover:text-neutral-900 dark:hover:text-white'
              }`}
            >
              <Icon className="w-[22px] h-[22px]" strokeWidth={active ? 2.25 : 1.75} />
            </button>
          );
        })}
      </nav>
    </div>
  );
}

export const BottomNav = React.memo(BottomNavInner) as typeof BottomNavInner;

