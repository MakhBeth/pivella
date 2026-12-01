import { useState, useEffect, useCallback, useMemo } from 'react';
import type { Fattura } from '../types';
import { useProfiloAttivo } from './useProfiloAttivo';
import type { IndexedDBManager } from '../lib/db/IndexedDBManager';

export function useFatture(dbManager: IndexedDBManager, dbReady: boolean, currentUserId: string | null) {
  const [records, setFatture] = useState<Fattura[]>([]);

  const profiloAttivo = useProfiloAttivo(currentUserId);
  const fatture = useMemo(() => records.filter(r => r.userId === currentUserId), [records, currentUserId]);

  // Load fatture from DB when user changes
  useEffect(() => {
    const profilo = profiloAttivo.current;
    if (!dbReady || !currentUserId || !profilo || profilo.userId !== currentUserId) return;

    const loadFatture = async () => {
      try {
        const savedFatture = await dbManager.getAllForUser('fatture', currentUserId);
        setFatture(prev => profilo.signal.aborted ? prev : savedFatture || []);
      } catch (error) {
        console.error('Errore caricamento fatture:', error);
      }
    };
    loadFatture();
  }, [dbManager, dbReady, currentUserId, profiloAttivo]);

  const addFattura = useCallback(async (fattura: Omit<Fattura, 'userId'> & { userId?: string }) => {
    if (!currentUserId) return;
    try {
      const fatturaWithUser: Fattura = dbManager.stamp({
        ...fattura,
        userId: currentUserId
      });
      await dbManager.put('fatture', fatturaWithUser);
      setFatture(prev => profiloAttivo.current?.userId === fatturaWithUser.userId ? [...prev, fatturaWithUser] : prev);
    } catch (error) {
      console.error('Errore aggiunta fattura:', error);
      throw error;
    }
  }, [dbManager, currentUserId, profiloAttivo]);

  const updateFattura = useCallback(async (input: Fattura) => {
    try {
      const fattura = dbManager.stamp(input);
      await dbManager.put('fatture', fattura);
      setFatture(prev => profiloAttivo.current?.userId === fattura.userId ? prev.map(f => f.id === fattura.id && f.userId === fattura.userId ? fattura : f) : prev);
    } catch (error) {
      console.error('Errore aggiornamento fattura:', error);
      throw error;
    }
  }, [dbManager, profiloAttivo]);

  const removeFattura = useCallback(async (id: string) => {
    try {
      await dbManager.delete('fatture', id);
      setFatture(prev => prev.filter(f => f.id !== id));
    } catch (error) {
      console.error('Errore eliminazione fattura:', error);
      throw error;
    }
  }, [dbManager]);

  return { fatture, setFatture, addFattura, updateFattura, removeFattura };
}
