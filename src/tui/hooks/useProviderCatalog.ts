import { useCallback, useEffect, useRef, useState } from 'react';
import type { ProviderType } from '../../config/schema.js';
import { fetchProviderModels, resolveModelsBaseUrl } from '../provider-api.js';

export function useProviderCatalog(type: ProviderType, baseUrl: string, apiKey: string, modes: { openai: boolean; anthropic: boolean; responses: boolean } | null) {
  const [status, setStatus] = useState<'idle' | 'testing' | 'success' | 'error'>('idle');
  const [error, setError] = useState('');
  const [models, setModels] = useState<string[]>([]);
  const current = useRef<AbortController>();
  const invalidate = useCallback(() => {
    current.current?.abort();
    current.current = undefined;
    setStatus('idle'); setError(''); setModels([]);
  }, []);
  useEffect(() => { invalidate(); return () => { current.current?.abort(); current.current = undefined; }; },
    [type, baseUrl, apiKey, modes?.openai, modes?.anthropic, modes?.responses, invalidate]);
  const load = useCallback(async () => {
    // Synchronous guard, independent of the next React render.
    if (current.current) return;
    const controller = new AbortController();
    current.current = controller;
    setStatus('testing'); setError('');
    try {
      const result = await fetchProviderModels(resolveModelsBaseUrl(type, baseUrl), apiKey, controller.signal);
      if (current.current !== controller || controller.signal.aborted) return;
      if (result.ok) { setModels(result.models); setStatus('success'); }
      else { setError(result.error); setModels([]); setStatus('error'); }
    } finally {
      if (current.current === controller) current.current = undefined;
    }
  }, [type, baseUrl, apiKey]);
  return { status, error, models, load, invalidate };
}
