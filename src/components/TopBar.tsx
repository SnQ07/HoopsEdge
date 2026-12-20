import { RefreshCw } from 'lucide-react';

export type ActiveView = 'slate' | 'props' | 'injuries' | 'accuracy';

interface TopBarProps {
  activeView: ActiveView;
  onSelectView: (view: ActiveView) => void;
  onRefresh: () => void;
  isRefreshing: boolean;
}

const NAV_ITEMS: Array<{ id: ActiveView; label: string }> = [
  { id: 'slate', label: 'Slate Picks' },
  { id: 'props', label: 'Prop Edge' },
  { id: 'injuries', label: 'Injuries & News' },
  { id: 'accuracy', label: 'Accuracy' },
];

export function TopBar({ activeView, onSelectView, onRefresh, isRefreshing }: TopBarProps) {
  return (
    <header className="border-b border-[#1F2937] bg-[#090D16]">
      <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-8 px-4 py-3.5 sm:px-6">
        <button
          type="button"
          onClick={() => onSelectView('slate')}
          className="font-display text-xl font-bold tracking-tight text-slate-50 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 rounded"
        >
          HoopsEdge
        </button>

        <nav className="flex items-center gap-5 sm:gap-7 overflow-x-auto" aria-label="Primary navigation">
          {NAV_ITEMS.map((item) => {
            const active = activeView === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectView(item.id)}
                className={`relative py-1.5 text-sm font-medium whitespace-nowrap shrink-0 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 rounded ${
                  active ? 'text-slate-50' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {item.label}
                {active && (
                  <span className="absolute inset-x-0 -bottom-px h-0.5 bg-emerald-500" aria-hidden="true" />
                )}
              </button>
            );
          })}
        </nav>

        <div className="shrink-0">
          <button
            type="button"
            onClick={onRefresh}
            disabled={isRefreshing}
            className="inline-flex items-center gap-2 rounded-md border border-emerald-500/40 bg-emerald-600/15 px-3.5 py-2 text-xs font-semibold text-emerald-300 transition-colors duration-150 hover:bg-emerald-600/25 disabled:opacity-50 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
            <span>{isRefreshing ? 'Syncing' : 'Refresh Slate'}</span>
          </button>
        </div>
      </div>
    </header>
  );
}
