import type { CedenteSnapshot, Config, EmittenteConfig } from '../../types';
import { CAMPI_EMITTENTE, chiavePartitaIva, coordinateBancarie, coordinatePresenti, ibanValido, recapitiEmittente, stessaPartitaIva } from '../cedente';

function concorde(values: (string | undefined)[]): string | undefined {
  const distinti = new Set(values.filter((v): v is string => Boolean(v?.trim())));
  return distinti.size === 1 ? distinti.values().next().value : undefined;
}

/** Riceve solo candidati da XML validati nel flusso Fatture, anche per ZIP e lotti. */
export function autoPopulateConfig(cedenti: CedenteSnapshot[], config: Config): Partial<Config> | null {
  let compatibili: CedenteSnapshot[];
  const updates: Partial<Config> = {};
  if (config.partitaIva?.trim()) {
    compatibili = cedenti.filter(cedente => stessaPartitaIva(cedente, config));
  } else {
    const chiavi = new Set(cedenti.map(chiavePartitaIva));
    const chiave = chiavi.size === 1 ? chiavi.values().next().value : undefined;
    if (!chiave) return null;
    const [paese, codice] = chiave.split(':');
    if (config.partitaIvaPaese?.trim() && paese !== config.partitaIvaPaese.trim().toUpperCase()) return null;
    const cf = config.emittente?.codiceFiscale?.trim().toUpperCase();
    if (cf && cedenti.some(c => c.emittente.codiceFiscale && c.emittente.codiceFiscale.toUpperCase() !== cf)) return null;
    updates.partitaIva = codice;
    updates.partitaIvaPaese = paese;
    compatibili = cedenti;
  }
  if (!compatibili.length) return null;

  // Senza un identificatore condiviso non possiamo associare l’IBAN al conto già configurato.
  const coordinate = coordinateBancarie(config);
  const pagamenti = compatibili.flatMap(c => c.pagamenti ?? []);
  const iban = concorde(pagamenti.filter(p => p.method === 'MP05' && p.iban && ibanValido(p.iban)).map(p => p.iban?.toUpperCase()));
  if (iban) {
    const confermaSoloAlias = !config.iban?.trim() && coordinate?.iban?.toUpperCase() === iban &&
      !coordinatePresenti({ ...coordinate, iban: undefined }) &&
      pagamenti.every(p => !p.iban || p.iban.toUpperCase() === iban);
    if (!coordinate || confermaSoloAlias) updates.iban = iban;
  }

  const emittente: Partial<EmittenteConfig> = { ...config.emittente };
  const recapiti = recapitiEmittente(config);
  let changed = false;
  for (const k of CAMPI_EMITTENTE) {
    // Stringa vuota nei nuovi campi = cancellazione esplicita, non assenza.
    if (k === 'denominazione' || k === 'telefono' || k === 'email') {
      if (emittente[k] !== undefined || (k !== 'denominazione' && recapiti[k]?.trim())) continue;
    } else if (emittente[k]?.trim()) continue;
    const valore = concorde(compatibili.map(c => c.emittente[k]));
    if (valore !== undefined) {
      emittente[k] = valore;
      changed = true;
    }
  }
  if (changed) updates.emittente = emittente as EmittenteConfig;
  return Object.keys(updates).length ? updates : null;
}
