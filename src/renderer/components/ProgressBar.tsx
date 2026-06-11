import { tabs } from '../state/browser';
import { useEffect, useState } from 'preact/hooks';
import { effect } from '@preact/signals';

export function ProgressBar() {
  const [isLoading, setIsLoading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const dispose = effect(() => {
      const activeTab = tabs.value.find(t => t.active);
      setIsLoading(!!activeTab?.isLoading);
    });
    return dispose;
  }, []);

  useEffect(() => {
    let interval: ReturnType<typeof setInterval>;
    let timeout: ReturnType<typeof setTimeout>;

    if (isLoading) {
      setVisible(true);
      setProgress(0);
      interval = setInterval(() => {
        setProgress(p => {
          const increment = (90 - p) / 10;
          return p + Math.max(increment, 0.5);
        });
      }, 200);
    } else {
      setProgress(100);
      timeout = setTimeout(() => {
        setVisible(false);
        setTimeout(() => setProgress(0), 200);
      }, 300);
    }

    return () => {
      clearInterval(interval);
      clearTimeout(timeout);
    };
  }, [isLoading]);

  return (
    <div className="absolute bottom-0 left-0 w-full h-[2px] z-[9999] pointer-events-none">
      <div 
        className="h-full bg-blue-500 transition-all ease-out duration-200"
        style={{ 
          width: `${progress}%`, 
          opacity: visible ? 1 : 0 
        }}
      />
    </div>
  );
}
