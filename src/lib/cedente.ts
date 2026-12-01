import type { CedenteSnapshot, Config, CoordinatePagamento, EmittenteConfig } from '../types';
import { toLatin1 } from './xml/generator';

export const CAMPI_EMITTENTE = ['codiceFiscale', 'denominazione', 'nome', 'cognome', 'indirizzo', 'numeroCivico', 'cap', 'comune', 'provincia', 'nazione', 'telefono', 'email'] as const satisfies readonly (keyof EmittenteConfig)[];

export function recapitiEmittente(config: Config) {
  return {
    telefono: config.emittente?.telefono ?? config.courtesyInvoice?.phone,
    email: config.emittente?.email ?? config.courtesyInvoice?.email,
  };
}

export function denominazioneLegacy(config: Config): string | undefined {
  if (config.emittente?.denominazione !== undefined) return;
  return config.courtesyInvoice?.companyName?.trim() || config.nomeAttivita?.trim() || undefined;
}

export function nomeCedente(emittente: Partial<EmittenteConfig>): string {
  return emittente.denominazione?.trim() || nomePersona(emittente);
}

export function nomePersona(emittente: Partial<EmittenteConfig>): string {
  return [emittente.nome?.trim(), emittente.cognome?.trim()].filter(Boolean).join(' ');
}

export function paeseIvaProfilo(config: Config): string {
  return config.partitaIvaPaese ?? 'IT';
}

type PartitaIva = Pick<CedenteSnapshot, 'partitaIva' | 'partitaIvaPaese' | 'partitaIvaNonVerificabile'>;

export function chiavePartitaIva(iva: PartitaIva): string | undefined {
  if (iva.partitaIvaNonVerificabile) return;
  const paese = iva.partitaIvaPaese?.trim().toUpperCase();
  const codice = iva.partitaIva?.trim().toUpperCase();
  if (!paese || !/^[A-Z]{2}$/.test(paese) || !codice || !/^[A-Z0-9 .+/\-]{1,28}$/.test(codice) || !/[A-Z0-9]/.test(codice)) return;
  if (paese === 'IT' && !/^\d{11}$/.test(codice)) return;
  return `${paese}:${codice}`;
}

export function stessaPartitaIva(iva: PartitaIva, config: Config): boolean {
  const chiave = chiavePartitaIva(iva);
  return Boolean(chiave && chiave === chiavePartitaIva({ partitaIva: config.partitaIva, partitaIvaPaese: paeseIvaProfilo(config) }));
}

export function coordinatePresenti(p: CoordinatePagamento): boolean {
  const campi = ['iban', 'bic', 'accountHolder', 'bank', 'sortCode', 'accountNumber', 'abi', 'cab'] as const;
  return campi.some(k => Boolean(p[k]?.trim()));
}

export function ibanValido(iban: string): boolean {
  const codice = iban.toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(codice) ||
      (codice.startsWith('IT') && !/^IT\d{2}[A-Z]\d{10}[A-Z0-9]{12}$/.test(codice)) ||
      (codice.startsWith('GB') && !/^GB\d{2}[A-Z]{4}\d{14}$/.test(codice))) return false;
  let resto = 0;
  for (const carattere of codice.slice(4) + codice.slice(0, 4)) {
    const valore = carattere.charCodeAt(0);
    resto = (valore <= 57 ? resto * 10 + valore - 48 : resto * 100 + valore - 55) % 97;
  }
  return resto === 1;
}

/** Coordinate del profilo per la cortesia. Un IBAN legacy è solo per il PDF. */
export function coordinateBancarie(config: Config): CoordinatePagamento | undefined {
  const ibanProfilo = config.iban?.trim() || undefined;
  const ibanLegacy = config.courtesyInvoice?.iban?.trim() || undefined;
  const contoProfilo = config.bic?.trim() || config.sortCode?.trim() || config.numeroConto?.trim() || config.intestatarioConto?.trim();
  const usaLegacy = !ibanProfilo && !contoProfilo;
  const coordinate = {
    iban: ibanProfilo ?? (usaLegacy ? ibanLegacy : undefined),
    bic: config.bic?.trim() || undefined,
    accountHolder: config.intestatarioConto?.trim() || undefined,
    // Il nome eventualmente registrato col vecchio IBAN non segue un conto diverso.
    bank: ibanLegacy && !usaLegacy && ibanLegacy !== ibanProfilo ? undefined : config.courtesyInvoice?.bankName?.trim() || undefined,
    sortCode: config.sortCode?.trim() || undefined,
    accountNumber: config.numeroConto?.trim() || undefined,
  };
  return coordinatePresenti(coordinate) ? coordinate : undefined;
}

export function cedenteDaProfilo(config: Config | null): CedenteSnapshot {
  const profilo = config ? { ...config.emittente, ...recapitiEmittente(config) } : undefined;
  const emittente: Partial<EmittenteConfig> = {};
  // Il riepilogo e l'XML vedono gli stessi campi valorizzati, senza alias commerciali.
  for (const key of CAMPI_EMITTENTE) {
    const valore = profilo?.[key];
    const testo = typeof valore === 'string' ? toLatin1(valore.trim()).trim() : '';
    if (testo) emittente[key] = testo;
  }
  if (config?.emittente?.nazione === undefined) emittente.nazione = 'IT';
  const coordinate = config ? coordinateBancarie(config) : undefined;
  return {
    source: 'profilo',
    emittente,
    partitaIva: config?.partitaIva?.trim(),
    partitaIvaPaese: config ? paeseIvaProfilo(config).trim() : undefined,
    ...(coordinate?.iban && !config?.iban?.trim() ? { ibanSoloCortesia: true } : {}),
    pagamenti: coordinate ? [{ ...coordinate, method: 'MP05' }] : undefined,
  };
}
