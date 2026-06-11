import { Omnibox } from './Omnibox';

export function TopBar() {
  return (
    <div className="w-full h-12 flex items-center px-4 bg-background/80 backdrop-blur-xl border-b border-border/50 select-none" style={{ WebkitAppRegion: 'drag' } as any}>
      {/* Traffic light spacer for macOS */}
      <div className="w-16 h-full flex-shrink-0" />
      
      <div className="flex gap-2 items-center text-neutral-500 mr-4" style={{ WebkitAppRegion: 'no-drag' } as any}>
        <button className="p-1.5 rounded hover:bg-black/5 dark:hover:bg-white/10 transition-colors">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M15 18l-6-6 6-6"/></svg>
        </button>
        <button className="p-1.5 rounded hover:bg-black/5 dark:hover:bg-white/10 transition-colors">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M9 18l6-6-6-6"/></svg>
        </button>
        <button className="p-1.5 rounded hover:bg-black/5 dark:hover:bg-white/10 transition-colors">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 2v6h-6"/><path d="M3 12a9 9 0 1 0 2.13-5.88L21 8"/></svg>
        </button>
      </div>

      <div className="flex-1 flex items-center justify-center" style={{ WebkitAppRegion: 'no-drag' } as any}>
        <Omnibox />
      </div>

      <div className="w-16 flex-shrink-0 flex justify-end items-center text-neutral-500" style={{ WebkitAppRegion: 'no-drag' } as any}>
        <button className="p-1.5 rounded hover:bg-black/5 dark:hover:bg-white/10 transition-colors">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="18" x2="21" y2="18"/></svg>
        </button>
      </div>
    </div>
  );
}
