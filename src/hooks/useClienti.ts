import { useState, useEffect, useCallback, useMemo } from 'react';
import type { Cliente } from '../types';
import { useProfiloAttivo } from './useProfiloAttivo';
import type { IndexedDBManager } from '../lib/db/IndexedDBManager';

export function useClienti(dbManager: IndexedDBManager, dbReady: boolean, currentUserId: string | null) {
  const [records, setClienti] = useState<Cliente[]>([]);

  const profiloAttivo = useProfiloAttivo(currentUserId);
  const clienti = useMemo(() => records.filter(r => r.userId === currentUserId), [records, currentUserId]);

  // Load clienti from DB when user changes
  useEffect(() => {
    const profilo = profiloAttivo.current;
    if (!dbReady || !currentUserId || !profilo || profilo.userId !== currentUserId) return;

    const loadClienti = async () => {
      try {
        const savedClienti = await dbManager.getAllForUser('clienti', currentUserId);
        setClienti(prev => profilo.signal.aborted ? prev : savedClienti || []);
      } catch (error) {
        console.error('Errore caricamento clienti:', error);
      }
    };
    loadClienti();
  }, [dbManager, dbReady, currentUserId, profiloAttivo]);

  const addCliente = useCallback(async (cliente: Omit<Cliente, 'userId'> & { userId?: string }) => {
    if (!currentUserId) return;
    try {
      const clienteWithUser: Cliente = dbManager.stamp({
        ...cliente,
        userId: currentUserId
      });
      await dbManager.put('clienti', clienteWithUser);
      setClienti(prev => profiloAttivo.current?.userId === clienteWithUser.userId ? [...prev, clienteWithUser] : prev);
    } catch (error) {
      console.error('Errore aggiunta cliente:', error);
      throw error;
    }
  }, [dbManager, currentUserId, profiloAttivo]);

  const updateCliente = useCallback(async (input: Cliente) => {
    try {
      const cliente = dbManager.stamp(input);
      await dbManager.put('clienti', cliente);
      setClienti(prev => profiloAttivo.current?.userId === cliente.userId ? prev.map(c => c.id === cliente.id && c.userId === cliente.userId ? cliente : c) : prev);
    } catch (error) {
      console.error('Errore aggiornamento cliente:', error);
      throw error;
    }
  }, [dbManager, profiloAttivo]);

  const removeCliente = useCallback(async (id: string) => {
    try {
      await dbManager.delete('clienti', id);
      setClienti(prev => prev.filter(c => c.id !== id));
    } catch (error) {
      console.error('Errore eliminazione cliente:', error);
      throw error;
    }
  }, [dbManager]);

  return { clienti, setClienti, addCliente, updateCliente, removeCliente };
}
