import type { CedenteSnapshot, Fattura, Cliente, ImportSummary, ValutaConfig } from '../../types';
import type { IndexedDBManager } from '../db/IndexedDBManager';
import { normalizzaDataXml } from './dateHelpers';
import { chiavePartitaIva, ibanValido } from '../cedente';
import { datiCedenteXML } from '../fatturaDocumento';
import { problemiCedenteXML } from '../xml/generator';
import { cedenteFromXml, pagamentiFromXml, condizioniPagamentoValide, elementiXml, figlioXml, figliXml, formatoBicXml, formatoImportoXml } from '../xml/cedenteFromXml';
import { riepilogoMonetarioDaXml } from '../xml/riepilogoMonetarioXml';
import { righeFromXml, type RigheFromXml } from '../xml/righeFromXml';

// Generate unique ID for entities
export const generateUniqueId = (index: number): string => {
  return `${Date.now()}-${Math.random().toString(36).substring(2, 11)}-${index}`;
};

// Compute duplicate key: normalize invoice number + date + amount
export const computeDuplicateKey = (numero: string | undefined, data: string, importo: number): string => {
  const normalizedNumero = (numero || '').trim();
  const date = new Date(data);
  // Validate date
  if (isNaN(date.getTime())) {
    throw new Error('Data fattura non valida');
  }
  const normalizedData = date.toISOString().split('T')[0]; // yyyy-mm-dd
  const normalizedImporto = importo.toFixed(2);
  return `${normalizedNumero}|${normalizedData}|${normalizedImporto}`;
};

// Chiave ricalcolata: le chiavi salvate hanno avuto formati diversi (| e -, importo in valuta), non si confrontano
export const getDuplicateKey = (fattura: Fattura): string => computeDuplicateKey(fattura.numero, fattura.data, fattura.importo);

// Types without userId for batch import (userId will be added by hooks)
type NewCliente = Omit<Cliente, 'userId'>;
type NewFattura = Omit<Fattura, 'userId'>;

function righeFields(r: Extract<RigheFromXml, { ok: true }>, valute: ValutaConfig[]): Partial<Fattura> {
  const base: Partial<Fattura> = { righe: r.righe, righeSource: 'xml' };
  if (r.valuta === 'EUR') return base;
  const simbolo = valute.find((v) => v.codice === r.valuta)?.simbolo ?? r.valuta;
  return { ...base, valuta: r.valuta, valutaSimbolo: simbolo, importoValuta: r.importoValuta, tassoCambio: r.tassoCambio, ...(r.dataCambio ? { dataCambio: r.dataCambio } : {}) };
}

/** Arricchisce una fattura senza righe solo se valuta e cambio coincidono: mai una doppia conversione. */
function enrich(f: Fattura, r: RigheFromXml): { fattura: Fattura } | { motivo: string } {
  if (!r.ok) return { motivo: r.motivo };
  const valutaSalvata = f.valuta || 'EUR';
  if (valutaSalvata !== r.valuta) return { motivo: `valuta dell'XML (${r.valuta}) diversa da quella salvata (${valutaSalvata})` };
  if (r.valuta === 'EUR') return { fattura: { ...f, righe: r.righe, righeSource: 'xml' } };
  if (f.tassoCambio !== undefined && r.tassoCambio !== undefined && Math.abs(f.tassoCambio - r.tassoCambio) / f.tassoCambio > 0.001) {
    return { motivo: `cambio dell'XML (${r.tassoCambio}) diverso da quello salvato (${f.tassoCambio})` };
  }
  return {
    fattura: {
      ...f,
      righe: r.righe,
      righeSource: 'xml',
      ...(r.dataCambio ? { dataCambio: r.dataCambio } : {}),
      ...(f.importoValuta === undefined && r.importoValuta !== undefined ? { importoValuta: r.importoValuta } : {}),
      ...(f.tassoCambio === undefined && r.tassoCambio !== undefined ? { tassoCambio: r.tassoCambio } : {}),
    },
  };
}

type Formato = (testo: string) => boolean;
const formato = (re: RegExp): Formato => testo => re.test(testo);
const lunghezza = (max: number): Formato => testo => testo.length <= max;
const importo2 = formato(formatoImportoXml);
const importo8 = formato(/^-?\d{1,11}\.\d{2,8}$/);
const aliquota: Formato = testo => /^\d{1,3}\.\d{2}$/.test(testo) && Number(testo) <= 100;
const dataXml: Formato = testo => Boolean(normalizzaDataXml(testo));
const paese = formato(/^[A-Z]{2}$/);
const cf = formato(/^[A-Z0-9]{11,16}$/);
const natura = formato(/^N[1-7](?:\.\d{1,2})?$/);

function campo(parent: Element | undefined, nome: string, valido: Formato, opzionale = false): boolean {
  const nodi = figliXml(parent, nome);
  if (!nodi.length) return opzionale;
  const [nodo] = nodi;
  const testo = nodo.textContent?.trim();
  return nodi.length === 1 && !nodo.namespaceURI && !Array.from(nodo.childNodes).some(n => n.nodeType === 1) && Boolean(testo && valido(testo));
}

function blocco(parent: Element | undefined, nome: string): Element | undefined {
  const nodi = figliXml(parent, nome);
  return nodi.length === 1 && !nodi[0].namespaceURI ? nodi[0] : undefined;
}

function anagraficaValida(anagrafica: Element | undefined): boolean {
  const denominazione = figliXml(anagrafica, 'Denominazione').length > 0;
  return denominazione
    ? campo(anagrafica, 'Denominazione', lunghezza(80)) && !figlioXml(anagrafica, 'Nome') && !figlioXml(anagrafica, 'Cognome')
    : campo(anagrafica, 'Nome', lunghezza(60)) && campo(anagrafica, 'Cognome', lunghezza(60));
}

function sedeValida(sede: Element | undefined): boolean {
  return campo(sede, 'Indirizzo', lunghezza(60)) && campo(sede, 'CAP', formato(/^\d{5}$/)) &&
    campo(sede, 'Comune', lunghezza(60)) && campo(sede, 'Nazione', paese) &&
    campo(sede, 'NumeroCivico', lunghezza(8), true) && campo(sede, 'Provincia', paese, true);
}

function dettagliValidi(corpo: Element): boolean {
  return figliXml(corpo, 'DatiPagamento').every(pagamento => {
    const dettagli = figliXml(pagamento, 'DettaglioPagamento');
    return !pagamento.namespaceURI && campo(pagamento, 'CondizioniPagamento', condizioniPagamentoValide) && dettagli.length > 0 && dettagli.every(p =>
      !p.namespaceURI && campo(p, 'ModalitaPagamento', formato(/^MP(?:0[1-9]|1\d|2[0-3])$/)) && campo(p, 'ImportoPagamento', importo2) &&
      campo(p, 'DataRiferimentoTerminiPagamento', dataXml, true) && campo(p, 'DataScadenzaPagamento', dataXml, true) &&
      campo(p, 'IBAN', ibanValido, true) && campo(p, 'BIC', formato(formatoBicXml), true) &&
      campo(p, 'ABI', formato(/^\d{5}$/), true) && campo(p, 'CAB', formato(/^\d{5}$/), true) &&
      campo(p, 'Beneficiario', lunghezza(200), true) && campo(p, 'IstitutoFinanziario', lunghezza(80), true));
  });
}

function corpoValido(corpo: Element): boolean {
  const dati = blocco(blocco(corpo, 'DatiGenerali'), 'DatiGeneraliDocumento');
  if (corpo.namespaceURI || !campo(dati, 'Data', dataXml) || !campo(dati, 'Numero', lunghezza(20)) ||
      !campo(dati, 'TipoDocumento', formato(/^TD(?:0[1-6]|1[6-9]|2\d)$/)) || !campo(dati, 'Divisa', formato(/^[A-Z]{3}$/)) ||
      !campo(dati, 'ImportoTotaleDocumento', importo2, true)) return false;
  const beni = blocco(corpo, 'DatiBeniServizi');
  const linee = figliXml(beni, 'DettaglioLinee');
  const riepiloghi = figliXml(beni, 'DatiRiepilogo');
  return linee.length > 0 && riepiloghi.length > 0 && linee.every(riga =>
    !riga.namespaceURI && campo(riga, 'NumeroLinea', testo => /^\d{1,4}$/.test(testo) && Number(testo) > 0) &&
    campo(riga, 'Descrizione', lunghezza(1000)) && campo(riga, 'Quantita', formato(/^\d{1,12}\.\d{2,8}$/), true) &&
    campo(riga, 'PrezzoUnitario', importo8) && campo(riga, 'PrezzoTotale', importo8) &&
    campo(riga, 'AliquotaIVA', aliquota) && campo(riga, 'Natura', natura, true) &&
    figliXml(riga, 'ScontoMaggiorazione').every(sconto =>
      campo(sconto, 'Tipo', formato(/^(SC|MG)$/)) && campo(sconto, 'Percentuale', aliquota, true) && campo(sconto, 'Importo', importo8, true))) &&
    riepiloghi.every(r => !r.namespaceURI && campo(r, 'AliquotaIVA', aliquota) && campo(r, 'Natura', natura, true) &&
      campo(r, 'ImponibileImporto', importo2) && campo(r, 'Imposta', importo2) &&
      campo(r, 'SpeseAccessorie', importo2, true) && campo(r, 'Arrotondamento', importo8, true)) && dettagliValidi(corpo);
}

/** Filtro locale per proporre dati profilo: non controlla tutte le regole XSD/SdI né la rappresentabilità delle righe. */
function candidatoProfilo(root: Element, cedente: CedenteSnapshot, importo: number): boolean {
  const versione = root.getAttribute('versione') ?? '';
  if (root.localName !== 'FatturaElettronica' || root.namespaceURI !== 'http://ivaservizi.agenziaentrate.gov.it/docs/xsd/fatture/v1.2' ||
      !['FPR12', 'FPA12'].includes(versione) || !Number.isFinite(importo) || !chiavePartitaIva(cedente)) return false;
  const [header, ...corpi] = elementiXml(root);
  if (!header || header.localName !== 'FatturaElettronicaHeader' || header.namespaceURI ||
      Array.from(root.childNodes).some(node => (node.nodeType === 3 || node.nodeType === 4) && node.textContent?.trim())) return false;
  const ultimo = corpi[corpi.length - 1];
  if (ultimo?.localName === 'Signature' && ultimo.namespaceURI === 'http://www.w3.org/2000/09/xmldsig#') corpi.pop();
  if (!corpi.length || !corpi.every(corpo => corpo.localName === 'FatturaElettronicaBody' && corpoValido(corpo))) return false;
  const trasmissione = blocco(header, 'DatiTrasmissione');
  const trasmittente = blocco(trasmissione, 'IdTrasmittente');
  if (!campo(trasmissione, 'FormatoTrasmissione', testo => testo === versione) || !campo(trasmissione, 'ProgressivoInvio', lunghezza(10)) ||
      !campo(trasmissione, 'CodiceDestinatario', formato(/^[A-Z0-9]{6,7}$/)) ||
      !campo(trasmittente, 'IdPaese', paese) || !campo(trasmittente, 'IdCodice', lunghezza(28))) return false;
  const fornitore = blocco(header, 'CedentePrestatore');
  const fiscale = blocco(fornitore, 'DatiAnagrafici');
  const iva = blocco(fiscale, 'IdFiscaleIVA');
  const contatti = blocco(fornitore, 'Contatti');
  if (!campo(iva, 'IdPaese', paese) || !campo(iva, 'IdCodice', lunghezza(28)) || !campo(fiscale, 'CodiceFiscale', cf, true) ||
      !campo(fiscale, 'RegimeFiscale', formato(/^RF(?:0[124-9]|1\d|20)$/)) || !anagraficaValida(blocco(fiscale, 'Anagrafica')) ||
      !sedeValida(blocco(fornitore, 'Sede')) || (figlioXml(fornitore, 'Contatti') && !contatti) ||
      !campo(contatti, 'Telefono', lunghezza(12), true) || !campo(contatti, 'Email', lunghezza(256), true)) return false;
  const cliente = blocco(header, 'CessionarioCommittente');
  const sedeCliente = blocco(cliente, 'Sede');
  const datiCliente = blocco(cliente, 'DatiAnagrafici');
  const ivaCliente = blocco(datiCliente, 'IdFiscaleIVA');
  if (!anagraficaValida(blocco(datiCliente, 'Anagrafica')) || !sedeValida(sedeCliente) || !campo(datiCliente, 'CodiceFiscale', cf, true) ||
      (figlioXml(datiCliente, 'IdFiscaleIVA') && (!campo(ivaCliente, 'IdPaese', paese) || !campo(ivaCliente, 'IdCodice', lunghezza(28))))) return false;
  if (problemiCedenteXML(datiCedenteXML(cedente)).some(p => p.campo !== 'emittente.codiceFiscale' || Boolean(cedente.emittente.codiceFiscale))) return false;
  return true;
}

// Shared function to process batch import
// dbManager is optional - if null, DB save is skipped (caller handles persistence)
export const processBatchXmlFiles = async (
  xmlFiles: Array<{ name: string; content: string }>,
  existingFatture: Fattura[],
  existingClienti: Cliente[],
  parseFatturaXML: (xmlContent: string) => any,
  dbManager?: IndexedDBManager | null,
  parseDocument: (xml: string) => Document = (xml) => new DOMParser().parseFromString(xml, 'text/xml'),
  valute: ValutaConfig[] = [{ codice: 'EUR', simbolo: '€' }],
): Promise<{
  summary: ImportSummary;
  newFatture: NewFattura[];
  newClienti: NewCliente[];
  enrichedFatture: Fattura[];
  cedentiValidi: CedenteSnapshot[];
}> => {
  const summary: ImportSummary = {
    total: xmlFiles.length,
    imported: 0,
    duplicates: 0,
    enriched: 0,
    failed: 0,
    failedFiles: [],
    righeNonImportate: [],
  };

  const newFatture: NewFattura[] = [];
  const newClienti: NewCliente[] = [];
  const enrichedFatture: Fattura[] = [];
  const cedentiValidi: CedenteSnapshot[] = [];
  const existingByKey = new Map<string, Fattura>();
  for (const f of existingFatture) {
    try { existingByKey.set(getDuplicateKey(f), f); } catch { /* data non valida: non confrontabile */ }
  }
  const batchKeys = new Set<string>();

  for (let i = 0; i < xmlFiles.length; i++) {
    const { name, content } = xmlFiles[i];
    try {
      // Check if file content is missing (read error)
      if (!content) {
        summary.failed++;
        summary.failedFiles.push({ filename: name, error: 'Impossibile leggere il file' });
        continue;
      }

      const parsed = parseFatturaXML(content);

      if (!parsed) {
        summary.failed++;
        summary.failedFiles.push({ filename: name, error: 'Errore parsing XML' });
        continue;
      }

      // Check for duplicate - catch errors from invalid dates
      let duplicateKey: string;
      try {
        duplicateKey = computeDuplicateKey(parsed.numero, parsed.data, parsed.importo);
      } catch (error: any) {
        summary.failed++;
        summary.failedFiles.push({
          filename: name,
          error: error?.message || String(error) || 'Errore validazione dati'
        });
        continue;
      }

      const doc = parseDocument(content);
      const righe = righeFromXml(doc);
      const root = doc.documentElement;
      const cedente = root && !doc.getElementsByTagName('parsererror').length ? cedenteFromXml(root) : undefined;
      if (root && cedente && candidatoProfilo(root, cedente, parsed.importo)) {
        // Per il profilo conta l'intero file, anche se l'archivio conserva un record per file.
        const pagamenti = figliXml(root, 'FatturaElettronicaBody').flatMap(pagamentiFromXml);
        cedentiValidi.push({ ...cedente, pagamenti });
      }
      const esistente = existingByKey.get(duplicateKey);
      if (esistente || batchKeys.has(duplicateKey)) {
        const arricchita = esistente && !esistente.righe?.length ? enrich(esistente, righe) : null;
        if (arricchita && 'fattura' in arricchita) {
          enrichedFatture.push(arricchita.fattura);
          existingByKey.set(duplicateKey, arricchita.fattura);
          summary.enriched++;
        } else {
          if (arricchita && 'motivo' in arricchita) summary.righeNonImportate.push({ filename: name, motivo: arricchita.motivo });
          summary.duplicates++;
        }
        continue;
      }
      batchKeys.add(duplicateKey);

      // Find or create cliente
      let clienteId = existingClienti.find(c => c.piva === parsed.clientePiva)?.id;
      if (!clienteId) {
        clienteId = newClienti.find(c => c.piva === parsed.clientePiva)?.id;
      }

      if (!clienteId && parsed.clienteNome) {
        const nuovoCliente: NewCliente = {
          id: generateUniqueId(i),
          nome: parsed.clienteNome,
          piva: parsed.clientePiva || '',
          email: parsed.clienteEmail || '',
          indirizzo: parsed.clienteIndirizzo || '',
          numeroCivico: parsed.clienteNumeroCivico || '',
          cap: parsed.clienteCap || '',
          comune: parsed.clienteComune || '',
          provincia: parsed.clienteProvincia || '',
          nazione: parsed.clienteNazione || ''
        };
        newClienti.push(nuovoCliente);
        clienteId = nuovoCliente.id;
      }

      const corpo = cedente ? figlioXml(root, 'FatturaElettronicaBody') : undefined;
      const riepilogoMonetarioXml = corpo ? riepilogoMonetarioDaXml(corpo) : undefined;
      const nuovaFattura: NewFattura = {
        id: generateUniqueId(i),
        numero: parsed.numero,
        importo: parsed.importo,
        data: parsed.data,
        dataIncasso: parsed.dataIncasso,
        clienteId: clienteId || '',
        clienteNome: parsed.clienteNome,
        duplicateKey,
        ...(righe.ok ? righeFields(righe, valute) : {}),
        ...(riepilogoMonetarioXml ? { riepilogoMonetarioXml } : {}),
        cedente: cedente ?? { source: 'xml', emittente: {} },
      };

      if (!righe.ok) summary.righeNonImportate.push({ filename: name, motivo: righe.motivo });

      newFatture.push(nuovaFattura);
      summary.imported++;
    } catch (error: any) {
      summary.failed++;
      summary.failedFiles.push({
        filename: name,
        error: error?.message || String(error) || 'Errore sconosciuto'
      });
    }
  }

  // Save all new clienti and fatture in parallel for better performance
  // Only if dbManager is provided (otherwise caller handles persistence)
  if (dbManager) {
    await Promise.all([
      ...newClienti.map(cliente => dbManager.put('clienti', cliente)),
      ...newFatture.map(fattura => dbManager.put('fatture', fattura)),
      ...enrichedFatture.map(fattura => dbManager.put('fatture', fattura))
    ]);
  }

  return { summary, newFatture, newClienti, enrichedFatture, cedentiValidi };
};

type EsitoImportXml = Awaited<ReturnType<typeof processBatchXmlFiles>>;

/** Le scritture restano legate al profilo di partenza; solo la UI è annullata al cambio. */
export async function salvaImportXml(
  result: EsitoImportXml,
  scritture: {
    addCliente: (cliente: NewCliente) => Promise<void>;
    addFattura: (fattura: NewFattura) => Promise<void>;
    updateFattura: (fattura: Fattura) => Promise<void>;
  },
  signal: AbortSignal,
  completa: () => void,
): Promise<void> {
  for (const cliente of result.newClienti) await scritture.addCliente(cliente);
  for (const fattura of result.newFatture) await scritture.addFattura(fattura);
  for (const fattura of result.enrichedFatture) await scritture.updateFattura(fattura);
  if (!signal.aborted) completa();
}
