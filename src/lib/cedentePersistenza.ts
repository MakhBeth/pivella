import { isDataXmlNormalizzata } from './utils/dateHelpers';
import { condizioniPagamentoValide } from './xml/cedenteFromXml';

const oggetto = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const testoOpzionale = (x: unknown) => x === undefined || typeof x === 'string';
const nuoviCampi = ['denominazione', 'telefono', 'email'];

export function validaCampiCedenteConfig(config: Record<string, unknown>): string | undefined {
  if (!testoOpzionale(config.partitaIvaPaese)) return 'Paese della P.IVA non valido';
  const emittente = config.emittente;
  if (oggetto(emittente) && !nuoviCampi.every(k => testoOpzionale(emittente[k]))) {
    return 'Denominazione o recapiti dell’emittente non validi';
  }
}

function testiOpzionali(x: unknown, campi: string[]): boolean {
  return oggetto(x) && campi.every(campo => testoOpzionale(x[campo]));
}

export function validaCedenteFattura(cedente: unknown): string | undefined {
  if (cedente === undefined) return;
  if (!oggetto(cedente) || (cedente.source !== 'profilo' && cedente.source !== 'xml') ||
      !testiOpzionali(cedente, ['partitaIva', 'partitaIvaPaese', 'regimeFiscale']) ||
      (cedente.partitaIvaNonVerificabile !== undefined && typeof cedente.partitaIvaNonVerificabile !== 'boolean') ||
      (cedente.ibanSoloCortesia !== undefined && typeof cedente.ibanSoloCortesia !== 'boolean') ||
      !testiOpzionali(cedente.emittente, [...nuoviCampi, 'codiceFiscale', 'nome', 'cognome', 'indirizzo', 'numeroCivico', 'cap', 'comune', 'provincia', 'nazione'])) {
    return 'Dati del cedente non validi';
  }
  if (cedente.pagamenti !== undefined && (!Array.isArray(cedente.pagamenti) || !cedente.pagamenti.every(p =>
    oggetto(p) && testiOpzionali(p, ['method', 'iban', 'bic', 'accountHolder', 'bank', 'abi', 'cab', 'sortCode', 'accountNumber']) &&
    (p.condizioni === undefined || condizioniPagamentoValide(p.condizioni)) &&
    (p.coordinateNonVerificabili === undefined || typeof p.coordinateNonVerificabili === 'boolean') &&
    (p.dueDate === undefined || isDataXmlNormalizzata(p.dueDate)) && (p.currency === undefined || (typeof p.currency === 'string' && /^[A-Z]{3}$/.test(p.currency))) &&
    (p.amount === undefined || (Number.isFinite(p.amount) && typeof p.currency === 'string'))))) {
    return 'Coordinate di pagamento del cedente non valide';
  }
}

export function validaRiepilogoMonetarioXml(riepilogo: unknown): string | undefined {
  if (riepilogo === undefined) return;
  if (!oggetto(riepilogo) || typeof riepilogo.divisa !== 'string' || !/^[A-Z]{3}$/.test(riepilogo.divisa) ||
      !['totale', 'imponibile', 'imposta', 'arrotondamento', 'bollo'].every(k => riepilogo[k] === undefined || Number.isFinite(riepilogo[k])) ||
      (riepilogo.imponibile === undefined) !== (riepilogo.imposta === undefined)) {
    return 'Riepilogo monetario XML non valido';
  }
}

/** Verifica i nuovi campi anche nei backup manuali, prima di sostituire i record. */
export function validaCampiCedenteBackup(data: unknown): string | undefined {
  if (!oggetto(data)) return;
  if (Array.isArray(data.config)) {
    for (const config of data.config) {
      const errore = oggetto(config) ? validaCampiCedenteConfig(config) : undefined;
      if (errore) return errore;
    }
  }
  if (Array.isArray(data.fatture)) {
    for (const fattura of data.fatture) {
      const errore = oggetto(fattura) ? validaCedenteFattura(fattura.cedente) ?? validaRiepilogoMonetarioXml(fattura.riepilogoMonetarioXml) : undefined;
      if (errore) return errore;
    }
  }
}
