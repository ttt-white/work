import { useRef, useState } from 'react';

export function useOperation(refresh: () => void) {
  const [error, fail] = useState('');
  const [busy, working] = useState(false);
  const locked = useRef(false);
  const run = async (operation: () => Promise<unknown>) => {
    if (locked.current) return false;
    locked.current = true;
    working(true);
    fail('');
    try {
      await operation();
      return true;
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      locked.current = false;
      working(false);
      refresh();
    }
  };
  return { run, error, busy, fail };
}
