import { tabs } from '../state/browser';

export function TabStrip() {
  return (
    <div className="flex items-end px-2 gap-1 overflow-hidden">
      {tabs.value.map((tab) => (
        <div
          key={tab.id}
          onClick={() => {
            if (window.api) window.api.tabs.activate(tab.id);
          }}
          className={`group relative flex items-center h-8 w-[200px] min-w-[40px] flex-shrink px-3 rounded-t-lg cursor-default select-none transition-all duration-200 ${tab.active
              ? 'bg-background text-foreground shadow-[0_-2px_8px_rgba(0,0,0,0.05)] z-10'
              : 'bg-transparent text-neutral-500 hover:bg-black/5 dark:hover:bg-white/5 hover:text-foreground z-0'
            }`}
        >
          {/* subtle separator for inactive tabs */}
          {!tab.active && (
            <div className="absolute left-0 w-px h-4 bg-border -translate-x-0.5 group-hover:opacity-0 transition-opacity" />
          )}

          {tab.favicon ? (
            <img src={tab.favicon} alt="" className="w-4 h-4 mr-2 object-contain" />
          ) : (
            <div className="w-4 h-4 mr-2 flex-shrink-0 bg-black/10 dark:bg-white/10 rounded-sm" />
          )}

          <span className="flex-1 truncate text-xs font-medium">{tab.title || 'Loading...'}</span>

          <button
            className="w-5 h-5 rounded hover:bg-black/10 dark:hover:bg-white/10 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity"
            onClick={(e) => {
              e.stopPropagation();
              if (window.api) window.api.tabs.close(tab.id);
            }}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M18 6L6 18M6 6l12 12" />
            </svg>
          </button>
        </div>
      ))}

      <button
        className="h-8 w-8 ml-1 rounded-lg hover:bg-black/5 dark:hover:bg-white/10 flex items-center justify-center text-neutral-500 transition-colors"
        onClick={() => {
          if (window.api) window.api.tabs.create();
        }}
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <path d="M12 5v14M5 12h14" />
        </svg>
      </button>
    </div>
  );
}
