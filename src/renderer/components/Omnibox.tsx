import { useState, useEffect } from 'preact/hooks';
import { signal } from '@preact/signals';
import { currentUrl, tabs } from '../state/browser';

export const isFocused = signal(false);

export function Omnibox() {
  const [input, setInput] = useState(currentUrl.value);

  // Sync input when currentUrl changes from outside (e.g., navigating)
  useEffect(() => {
    if (!isFocused.value) {
      setInput(currentUrl.value);
    }
  }, [currentUrl.value]);

  const handleSubmit = (e: Event) => {
    e.preventDefault();
    const activeTab = tabs.value.find(t => t.active);
    if (activeTab && window.api) {
      window.api.tabs.navigate(activeTab.id, input);
      (document.activeElement as HTMLElement)?.blur();
    }
  };

  return (
    <form 
      onSubmit={handleSubmit}
      className={`relative flex-1 max-w-[600px] h-8 mx-auto transition-all duration-200 ease-out ${
        isFocused.value ? 'scale-105' : 'scale-100'
      }`}
    >
      <div className={`absolute inset-0 rounded-lg transition-colors duration-200 ${
        isFocused.value 
          ? 'bg-background ring-1 ring-accent shadow-[0_4px_16px_rgba(37,99,235,0.15)]' 
          : 'bg-black/5 dark:bg-white/10 hover:bg-black/10 dark:hover:bg-white/15'
      }`} />
      
      <input
        type="text"
        value={input}
        onInput={(e) => setInput((e.target as HTMLInputElement).value)}
        onFocus={() => {
          isFocused.value = true;
          // Select all text on focus for easy replacement
          setTimeout(() => document.execCommand('selectAll', false, undefined), 0);
        }}
        onBlur={() => {
          isFocused.value = false;
          setInput(currentUrl.value);
        }}
        className="relative w-full h-full bg-transparent px-4 text-sm text-center focus:text-left text-foreground outline-none placeholder:text-neutral-500 dark:placeholder:text-neutral-400"
        placeholder="Search or enter website name"
      />
    </form>
  );
}
