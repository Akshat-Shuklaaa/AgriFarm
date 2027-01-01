import { useEffect, useRef } from 'react';
import { api } from './api';

// Poll the small revision counter only while this tab is visible.
export function useWorkspaceRefresh(refresh: () => void) {
  const latest = useRef(refresh);
  useEffect(() => {
    latest.current = refresh;
  }, [refresh]);
  useEffect(() => {
    let revision: string | undefined,
      disposed = false,
      pending = false;
    async function check() {
      if (document.hidden || pending) return;
      pending = true;
      try {
        const result = await api.revision();
        if (disposed) return;
        if (revision !== undefined && revision !== result.data) latest.current();
        revision = result.data;
      } catch (error) {
        if (!disposed && (error as { status?: number }).status === 401) location.reload();
      } finally {
        pending = false;
      }
    }
    void check();
    const source = api.updates();
    source.onopen = () => void check();
    let debounce: ReturnType<typeof setTimeout>;
    source.onmessage = (event) => {
      if (event.data === 'expired') {
        source.close();
        location.reload();
        return;
      }
      clearTimeout(debounce);
      debounce = setTimeout(check, 180);
    };
    const timer = setInterval(check, 10000);
    document.addEventListener('visibilitychange', check);
    return () => {
      disposed = true;
      clearInterval(timer);
      source.close();
      clearTimeout(debounce);
      document.removeEventListener('visibilitychange', check);
    };
  }, []);
}
