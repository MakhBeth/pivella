import type { CedenteSnapshot, CondizioniPagamentoXml, PagamentoSnapshot } from '../../types';
import { normalizzaDataXml } from '../utils/dateHelpers';

export function elementiXml(parent: Element | null | undefined): Element[] {
  return parent ? Array.from(parent.childNodes).filter((node): node is Element => node.nodeType === 1) : [];
}

export function figliXml(parent: Element | null | undefined, nome: string): Element[] {
  return elementiXml(parent).filter(node => node.localName === nome);
}

export function figlioXml(parent: Element | null | undefined, nome: string): Element | undefined {
  return figliXml(parent, nome)[0];
}

export function testoXml(parent: Element | undefined, nome: string): string | undefined {
  return figlioXml(parent, nome)?.textContent?.trim() || undefined;
}

export function condizioniPagamentoValide(valore: unknown): valore is CondizioniPagamentoXml {
  return valore === 'TP01' || valore === 'TP02' || valore === 'TP03';
}

export function pagamentiFromXml(body: Element): PagamentoSnapshot[] {
  return figliXml(body, 'DatiPagamento').flatMap(blocco => {
    const condizioni = !blocco.namespaceURI ? testoXmlUnivoco(blocco, 'CondizioniPagamento') : undefined;
    return figliXml(blocco, 'DettaglioPagamento').map(p => pagamentoDaXml(p, body, condizioniPagamentoValide(condizioni) ? condizioni : undefined));
  });
}

export const formatoImportoXml = /^-?\d{1,11}\.\d{2}$/;
export const formatoBicXml = /^[A-Z]{6}[A-Z2-9][A-NP-Z0-9]([A-Z0-9]{3})?$/;

function figlioUnivoco(parent: Element | undefined, nome: string): Element | undefined {
  const [campo, duplicato] = figliXml(parent, nome);
  return !duplicato && !campo?.namespaceURI ? campo : undefined;
}

export function testoXmlUnivoco(parent: Element | undefined, nome: string): string | undefined {
  const campo = figlioUnivoco(parent, nome);
  if (elementiXml(campo).length) return;
  return campo?.textContent?.trim() || undefined;
}

function pagamentoDaXml(p: Element, body: Element, condizioni: CondizioniPagamentoXml | undefined): PagamentoSnapshot {
  const dati = figlioXml(figlioXml(body, 'DatiGenerali'), 'DatiGeneraliDocumento');
  const valuta = testoXmlUnivoco(dati, 'Divisa');
  const currency = valuta && /^[A-Z]{3}$/.test(valuta) ? valuta : undefined;
  const importo = testoXmlUnivoco(p, 'ImportoPagamento');
  const amount = currency && importo && formatoImportoXml.test(importo) ? Number(importo) : undefined;
  const campiConto = {
    iban: 'IBAN', bic: 'BIC', accountHolder: 'Beneficiario', bank: 'IstitutoFinanziario', abi: 'ABI', cab: 'CAB',
  } as const;
  const coordinate = Object.fromEntries(Object.entries(campiConto).map(([campo, tag]) => [campo, testoXmlUnivoco(p, tag)]));
  // Un campo presente ma ambiguo non è un campo mancante: non autorizza l’export né il fallback.
  const ambiguo = Boolean(p.namespaceURI) || Object.entries(campiConto).some(([campo, tag]) => figliXml(p, tag).length > 0 && !coordinate[campo]);
  return {
    ...(condizioni ? { condizioni } : {}),
    amount,
    currency,
    dueDate: normalizzaDataXml(testoXmlUnivoco(p, 'DataScadenzaPagamento')),
    method: p.namespaceURI ? undefined : testoXmlUnivoco(p, 'ModalitaPagamento'),
    ...(ambiguo ? { coordinateNonVerificabili: true } : {}),
    ...coordinate,
  };
}

export function cedenteFromXml(root: Element): CedenteSnapshot {
  const cedente = figlioXml(figlioXml(root, 'FatturaElettronicaHeader'), 'CedentePrestatore');
  const dati = figlioXml(cedente, 'DatiAnagrafici') ?? cedente;
  const iva = figlioXml(dati, 'IdFiscaleIVA');
  const cedenteUnivoco = figlioUnivoco(figlioUnivoco(root, 'FatturaElettronicaHeader'), 'CedentePrestatore');
  const datiUnivoci = figlioUnivoco(cedenteUnivoco, 'DatiAnagrafici');
  const ivaUnivoca = figlioUnivoco(datiUnivoci, 'IdFiscaleIVA');
  // L'identificativo leggibile può essere mostrato, ma non prova l'attribuzione se il percorso è ambiguo.
  const ivaVerificabile = elementiXml(ivaUnivoca).length === 2 &&
    /^[A-Z]{2}$/.test(testoXmlUnivoco(ivaUnivoca, 'IdPaese') ?? '') && Boolean(testoXmlUnivoco(ivaUnivoca, 'IdCodice'));
  const anagrafica = figlioXml(dati, 'Anagrafica') ?? dati;
  const sede = figlioXml(cedente, 'Sede');
  const contatti = figlioXml(cedente, 'Contatti');
  // L'archivio importa un record per file, dal primo corpo. Nel PDF diretto ogni corpo è separato.
  const corpo = figlioXml(root, 'FatturaElettronicaBody');
  const pagamenti = corpo ? pagamentiFromXml(corpo) : [];
  return {
    source: 'xml',
    partitaIva: testoXml(iva, 'IdCodice'),
    partitaIvaPaese: testoXml(iva, 'IdPaese'),
    ...(iva && !ivaVerificabile ? { partitaIvaNonVerificabile: true } : {}),
    regimeFiscale: testoXmlUnivoco(datiUnivoci, 'RegimeFiscale'),
    emittente: {
      codiceFiscale: testoXml(dati, 'CodiceFiscale'),
      denominazione: testoXml(anagrafica, 'Denominazione'),
      nome: testoXml(anagrafica, 'Nome'),
      cognome: testoXml(anagrafica, 'Cognome'),
      indirizzo: testoXml(sede, 'Indirizzo'),
      numeroCivico: testoXml(sede, 'NumeroCivico'),
      cap: testoXml(sede, 'CAP'),
      comune: testoXml(sede, 'Comune'),
      provincia: testoXml(sede, 'Provincia'),
      nazione: testoXml(sede, 'Nazione'),
      telefono: testoXml(contatti, 'Telefono'),
      email: testoXml(contatti, 'Email'),
    },
    pagamenti: pagamenti.length ? pagamenti : undefined,
  };
}
