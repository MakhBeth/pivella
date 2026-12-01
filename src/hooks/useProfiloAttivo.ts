import { useLayoutEffect, useRef } from 'react';

/** Le letture e le UI asincrone non sopravvivono al cambio di profilo, nemmeno A → B → A. */
export function useProfiloAttivo(userId: string | null) {
  const profilo = useRef<{ userId: string | null; signal: AbortSignal } | null>(null);
  useLayoutEffect(() => {
    const controller = new AbortController();
    profilo.current = { userId, signal: controller.signal };
    return () => {
      controller.abort();
      profilo.current = null;
    };
  }, [userId]);
  return profilo;
}

/** Non pubblica un risultato terminato dopo l'abbandono del profilo di partenza. */
export async function pubblicaPerProfiloAttivo<T>(signal: AbortSignal, attesa: Promise<T>, pubblica: (risultato: T) => void): Promise<void> {
  const risultato = await attesa;
  if (!signal.aborted) pubblica(risultato);
}
