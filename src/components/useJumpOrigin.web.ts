import { useEffect, useState } from 'react';

export function useJumpOrigin<T>() {
  const [origin, remember] = useState<T | null>(null);
  useEffect(() => {
    if (!origin) return;
    const timer = setTimeout(() => remember(null), 6500);
    return () => clearTimeout(timer);
  }, [origin]);
  return [origin, remember] as const;
}
