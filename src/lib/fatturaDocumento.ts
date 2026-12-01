/**
 * Da una fattura salvata ai suoi documenti: input dell'XML FatturaPA e
 * fattura di cortesia per il renderer PDF. Modulo puro, senza DOM né Node:
 * lo usano l'app (modale, conferma delle proposte, lista, pagina Cortesia)
 * e il server MCP, così i documenti escono uguali da entrambe le parti.
 */
import type { CedenteSnapshot, Cliente, Config, Fattura, FatturaRiga, PagamentoSnapshot } from '../types';
import { calcolaImportiXML, DatiEmittenteMancantiError, validaPartiXML, type FatturaXMLData } from './xml/generator';
import { condizioniPagamentoValide, formatoBicXml } from './xml/cedenteFromXml';
import { isDataXmlNormalizzata, parseDateLocal } from './utils/dateHelpers';
import { cedenteDaProfilo, chiavePartitaIva, coordinateBancarie, coordinatePresenti, denominazioneLegacy, ibanValido, nomeCedente, nomePersona, recapitiEmittente, stessaPartitaIva } from './cedente';
import type { Company, Invoice, Payment, PDFOptions } from './pdf/types';

export const FALLBACK_DESCRIZIONE = 'Prestazione professionale';
export const FORFETTARIO_LEGAL_REF = "Operazione in franchigia da IVA ai sensi dell'art. 1, commi 54-89, L. 190/2014";
const BOLLO_SOGLIA_EUR = 77.47;
const BOLLO_IMPORTO = 2;

const round2 = (n: number) => Math.round(n * 100) / 100;
const isForeign = (f: Fattura) => Boolean(f.valuta && f.valuta !== 'EUR' && f.tassoCambio);

/** Righe salvate, oppure una riga unica con il totale nella valuta originale. */
export function righeOrFallback(f: Fattura): { righe: FatturaRiga[]; fallback: boolean } {
  if (f.righe && f.righe.length > 0) return { righe: f.righe, fallback: false };
  const totale = f.importoValuta ?? f.importo;
  return { righe: [{ descrizione: FALLBACK_DESCRIZIONE, quantita: 1, prezzoUnitario: totale }], fallback: true };
}

/** Blocco cliente dell'XML dall'anagrafica, come in NuovaFatturaModal. */
export function clienteXMLData(c: Cliente | undefined, clienteNome: string): FatturaXMLData['cliente'] {
  if (!c) return { denominazione: clienteNome, nazione: '' };
  const out: FatturaXMLData['cliente'] = { denominazione: c.nome, nazione: c.nazione ?? '' };
  if (c.piva) out.partitaIva = c.piva;
  if (c.indirizzo) out.indirizzo = c.indirizzo;
  if (c.numeroCivico) out.numeroCivico = c.numeroCivico;
  if (c.cap) out.cap = c.cap;
  if (c.comune) out.comune = c.comune;
  if (c.provincia) out.provincia = c.provincia;
  if (c.codiceDestinatario) out.codiceDestinatario = c.codiceDestinatario;
  return out;
}

export function datiCedenteXML(cedente: CedenteSnapshot): Pick<FatturaXMLData, 'emittente' | 'partitaIva' | 'partitaIvaPaese' | 'iban' | 'bic' | 'beneficiario' | 'modalitaPagamento' | 'condizioniPagamento' | 'importoPagamentoEUR' | 'dataScadenzaPagamento' | 'dataRiferimentoPagamento'> {
  // La ricostruzione emette un solo pagamento: non sceglie un conto fra più rate diverse.
  const pagamenti = cedente.pagamenti ?? [];
  const pagamento = pagamenti.length === 1 ? pagamenti[0] : undefined;
  const importato = cedente.source === 'xml';
  const { emittente } = cedente;
  const condizioni = condizioniPagamentoValide(pagamento?.condizioni) ? pagamento.condizioni : undefined;
  // Il generatore ricostruisce un solo bonifico in EUR, senza ricalcolare una rata importata.
  const usaCoordinate = !cedente.ibanSoloCortesia && (!importato ||
    (pagamento?.currency === 'EUR' && !pagamento.coordinateNonVerificabili && Number.isFinite(pagamento.amount) && pagamento.method === 'MP05' &&
      condizioni && pagamento.iban && /^[A-Z0-9]+$/.test(pagamento.iban) && ibanValido(pagamento.iban) &&
      (!pagamento.bic || formatoBicXml.test(pagamento.bic))));
  return {
    emittente,
    partitaIva: cedente.partitaIva ?? '',
    partitaIvaPaese: cedente.partitaIvaPaese ?? '',
    iban: usaCoordinate ? pagamento?.iban : undefined,
    bic: usaCoordinate ? pagamento?.bic : undefined,
    beneficiario: importato ? pagamento?.accountHolder ?? null
      : emittente.nome && emittente.cognome ? nomePersona(emittente) : undefined,
    modalitaPagamento: pagamento?.method,
    condizioniPagamento: importato ? condizioni ?? null : undefined,
    importoPagamentoEUR: importato && usaCoordinate ? pagamento?.amount : undefined,
    dataScadenzaPagamento: importato ? (isDataXmlNormalizzata(pagamento?.dueDate) ? pagamento.dueDate : null) : undefined,
    dataRiferimentoPagamento: importato ? null : undefined,
  };
}

export function buildFatturaXMLData(f: Fattura, c: Cliente | undefined, config: Config | null): FatturaXMLData {
  if (f.cedente?.source === 'xml') {
    if (!chiavePartitaIva(f.cedente)) {
      throw new DatiEmittenteMancantiError([{ campo: 'partitaIva', messaggio: 'la Partita IVA del documento non è verificabile' }], true);
    }
    const regime = f.cedente.regimeFiscale;
    if (regime !== 'RF19') {
      const messaggio = regime ? `il regime fiscale ${regime} del documento non è supportato dal generatore forfettario (RF19)`
        : 'il documento non prova il regime fiscale RF19';
      throw new DatiEmittenteMancantiError([{ campo: 'regimeFiscale', messaggio }], true);
    }
  }
  const parti = { ...datiCedenteXML(f.cedente ?? cedenteDaProfilo(config)), cliente: clienteXMLData(c, f.clienteNome) };
  validaPartiXML(parti, Boolean(f.cedente));
  const foreign = isForeign(f);
  return {
    ...parti,
    numero: f.numero ?? '',
    data: f.data,
    righe: righeOrFallback(f).righe,
    valuta: foreign ? f.valuta : undefined,
    tassoCambio: foreign ? f.tassoCambio : undefined,
    dataCambio: foreign ? f.dataCambio || f.data : undefined,
  };
}

export function pagamentoPerCortesia({ dueDate, condizioni: _condizioni, ...pagamento }: PagamentoSnapshot): Payment {
  return { ...pagamento, ...(isDataXmlNormalizzata(dueDate) ? { regularPaymentDate: parseDateLocal(dueDate) } : {}) };
}

export function cedentePerCortesia(cedente: CedenteSnapshot): Company {
  const e = cedente.emittente;
  return {
    name: nomeCedente(e),
    vat: cedente.partitaIva ?? '',
    vatCountry: cedente.partitaIvaPaese,
    ...(cedente.partitaIvaNonVerificabile ? { partitaIvaNonVerificabile: true } : {}),
    taxCode: e.codiceFiscale,
    contacts: { tel: e.telefono, email: e.email },
    office: { address: e.indirizzo, number: e.numeroCivico, cap: e.cap, city: e.comune, district: e.provincia, country: e.nazione },
  };
}

/** Recapiti indipendenti; coordinate bancarie solo come un unico gruppo. */
export function completaCedenteCortesia(invoice: Invoice, config: Config): Invoice {
  const { invoicer } = invoice;
  if (!stessaPartitaIva({ partitaIva: invoicer.vat, partitaIvaPaese: invoicer.vatCountry, partitaIvaNonVerificabile: invoicer.partitaIvaNonVerificabile }, config)) return invoice;
  const recapiti = recapitiEmittente(config);
  const coordinate = coordinateBancarie(config);
  return {
    ...invoice,
    invoicer: { ...invoicer, contacts: { tel: invoicer.contacts?.tel || recapiti.telefono?.trim() || undefined, email: invoicer.contacts?.email || recapiti.email?.trim() || undefined } },
    installments: invoice.installments.map(inst => {
      if (!coordinate || [inst.payment, ...(inst.otherPayments ?? [])].some(p =>
        p && (p.coordinateNonVerificabili || coordinatePresenti(p) || p.method !== 'MP05'))) return inst;
      return {
        ...inst,
        payment: { ...inst.payment, ...coordinate },
        ...(inst.otherPayments?.length ? { otherPayments: inst.otherPayments.map(p => ({ ...p, ...coordinate })) } : {}),
      };
    }),
  };
}

export function buildCourtesyInvoice(f: Fattura, c: Cliente | undefined, config: Config): Invoice {
  const { righe: righeSalvate, fallback } = righeOrFallback(f);
  const riepilogoXml = f.riepilogoMonetarioXml;
  const currency = f.valuta || riepilogoXml?.divisa || 'EUR';
  // Nel multi-valuta Pivella il riepilogo XML è in EUR, ma le righe esposte restano in valuta originale.
  const importiInValuta = riepilogoXml?.divisa === currency ? riepilogoXml : undefined;
  const imponibile = importiInValuta?.imponibile;
  // La riga sintetica rappresenta i servizi, non il totale contabile comprensivo di IVA.
  const righe = fallback && imponibile !== undefined
    ? [{ descrizione: FALLBACK_DESCRIZIONE, quantita: 1, prezzoUnitario: imponibile }]
    : righeSalvate;
  // L’IVA documentale aggregata non dimostra l’aliquota della riga di ripiego.
  const tax = fallback && importiInValuta?.imposta ? undefined : 0;
  // Come fatturaPreview e generateFatturaXML: il totale è l'arrotondamento della
  // somma non arrotondata delle righe, non la somma degli importi già arrotondati.
  const lines = righe.map((r, i) => ({ number: i + 1, description: r.descrizione, quantity: r.quantita, singlePrice: r.prezzoUnitario, amount: round2(r.quantita * r.prezzoUnitario), tax }));
  const totale = round2(righe.reduce((sum, r) => sum + r.quantita * r.prezzoUnitario, 0));
  const totaleEUR = isForeign(f) ? round2(totale / f.tassoCambio!) : totale;
  const emittente = config.emittente;
  const ci = config.courtesyInvoice;
  const recapiti = recapitiEmittente(config);
  const coordinate = f.cedente ? undefined : coordinateBancarie(config);
  const [documentPayment, ...otherPayments] = (f.cedente?.pagamenti ?? []).map(pagamentoPerCortesia);
  let payment = documentPayment;
  if (payment && f.cedente?.source === 'profilo') {
    if (datiCedenteXML(f.cedente).iban) {
      const { totaleImponibileEUR } = calcolaImportiXML({ righe, valuta: f.valuta, tassoCambio: f.tassoCambio });
      payment = { ...payment, amount: Number(totaleImponibileEUR.toFixed(2)), currency: 'EUR', regularPaymentDate: parseDateLocal(f.data) };
    } else {
      payment = { ...payment, amount: totale };
    }
  }
  const invoice: Invoice = {
    invoicer: f.cedente ? cedentePerCortesia(f.cedente) : {
      name: nomeCedente(emittente ?? {}) || denominazioneLegacy(config),
      vat: config.partitaIva || ci?.vatNumber || '',
      contacts: { tel: recapiti.telefono, email: recapiti.email },
      office: emittente ? { address: emittente.indirizzo, number: emittente.numeroCivico, cap: emittente.cap, city: emittente.comune, district: emittente.provincia, country: emittente.nazione || 'IT' } : undefined,
    },
    invoicee: {
      name: c?.nome ?? f.clienteNome,
      vat: c?.piva ?? '',
      contacts: c?.email ? { email: c.email } : undefined,
      office: c ? { address: c.indirizzo, number: c.numeroCivico, cap: c.cap, city: c.comune, district: c.provincia, country: c.nazione || 'IT' } : undefined,
    },
    installments: [{
      number: f.numero ?? '',
      currency,
      totalAmount: importiInValuta?.totale ?? totale,
      rounding: importiInValuta?.arrotondamento,
      issueDate: parseDateLocal(f.data),
      lines,
      payment: payment ?? (coordinate ? { amount: totale, method: 'MP05', ...coordinate } : undefined),
      ...(otherPayments.length ? { otherPayments } : {}),
      taxSummary: {
        taxPercentage: 0,
        taxAmount: importiInValuta?.imposta ?? 0,
        paymentAmount: importiInValuta?.imponibile ?? totale,
        legalRef: riepilogoXml ? undefined : FORFETTARIO_LEGAL_REF,
      },
      stampDuty: f.cedente?.source === 'xml' ? riepilogoXml?.bollo : totaleEUR > BOLLO_SOGLIA_EUR ? BOLLO_IMPORTO : undefined,
    }],
  };
  return f.cedente ? completaCedenteCortesia(invoice, config) : invoice;
}

export function buildPdfOptions(config: Config, overrides: { locale?: string } = {}): PDFOptions {
  const ci = config.courtesyInvoice;
  const valute = config.valute?.length ? config.valute : [{ codice: 'EUR', simbolo: '€' }];
  return {
    colors: { primary: ci?.primaryColor || '#6699cc', text: ci?.textColor || '#033243' },
    footer: ci?.includeFooter !== false,
    footerText: ci?.footerText || undefined,
    footerLink: ci?.footerLink || undefined,
    locale: overrides.locale ?? ci?.locale ?? 'it',
    logoSrc: ci?.logoBase64,
    currencyMap: Object.fromEntries(valute.map((v) => [v.codice, v.simbolo])),
  };
}
