/**
 * XML to Invoice parser for FatturaPA
 * Adapted from digital-invoice-to-pdf for browser use
 */

import type { Invoice, Company, Line, Installment, TaxSummary } from './types';
import { cedentePerCortesia, pagamentoPerCortesia } from '../fatturaDocumento';
import { cedenteFromXml, pagamentiFromXml, figlioXml, figliXml } from '../xml/cedenteFromXml';
import { riepilogoMonetarioDaXml } from '../xml/riepilogoMonetarioXml';
import { normalizzaDataXml, parseDateLocal } from '../utils/dateHelpers';

// I valori dei blocchi non condivisi col cedente mantengono le regole del parser PDF.
function getText(parent: Element | Document, tag: string): string | undefined {
  const el = parent.getElementsByTagNameNS('*', tag)[0];
  return el?.textContent?.trim() || undefined;
}

// Helper to get number from node
function getNumber(parent: Element | Document, selector: string, fallback = 0): number {
  const text = getText(parent, selector);
  return text ? parseFloat(text) : fallback;
}

// Parse company data from XML element
function parseCompany(companyEl: Element | null): Company {
  if (!companyEl) {
    return { vat: '', name: '' };
  }

  const denominazione = getText(companyEl, 'Denominazione');
  const nome = getText(companyEl, 'Nome');
  const cognome = getText(companyEl, 'Cognome');

  const name = denominazione || [nome, cognome].filter(Boolean).join(' ') || undefined;

  const iva = companyEl.getElementsByTagNameNS('*', 'IdFiscaleIVA')[0];
  const vat = (iva && getText(iva, 'IdCodice')) || getText(companyEl, 'CodiceFiscale') || '';

  const company: Company = { vat, name };

  // Sede (address)
  const sede = figlioXml(companyEl, 'Sede');
  if (sede) {
    company.office = {
      address: getText(sede, 'Indirizzo'),
      number: getText(sede, 'NumeroCivico'),
      cap: getText(sede, 'CAP'),
      city: getText(sede, 'Comune'),
      district: getText(sede, 'Provincia'),
      country: getText(sede, 'Nazione'),
    };
  }

  // Contatti
  const contatti = figlioXml(companyEl, 'Contatti');
  if (contatti) {
    company.contacts = {
      tel: getText(contatti, 'Telefono'),
      email: getText(contatti, 'Email'),
    };
  }

  return company;
}

// Parse line item from XML element
function parseLine(lineEl: Element): Line {
  return {
    number: getNumber(lineEl, 'NumeroLinea', 1),
    description: getText(lineEl, 'Descrizione') || '',
    quantity: getNumber(lineEl, 'Quantita', 1),
    singlePrice: getNumber(lineEl, 'PrezzoUnitario'),
    amount: getNumber(lineEl, 'PrezzoTotale'),
    tax: getNumber(lineEl, 'AliquotaIVA'),
  };
}

// Parse installment (body) from XML element
function parseInstallment(bodyEl: Element): Installment {
  const generalData = figlioXml(figlioXml(bodyEl, 'DatiGenerali'), 'DatiGeneraliDocumento');
  const beniServizi = figlioXml(bodyEl, 'DatiBeniServizi');
  const [payment, ...otherPayments] = pagamentiFromXml(bodyEl).map(pagamentoPerCortesia);
  const riepilogo = figlioXml(beniServizi, 'DatiRiepilogo');
  const importi = riepilogoMonetarioDaXml(bodyEl);

  // Parse lines
  const lineElementsArray = figliXml(beniServizi, 'DettaglioLinee');
  const lines: Line[] = lineElementsArray.map(parseLine);
  const riepilogoConIva = Boolean(importi?.imposta || getNumber(riepilogo || bodyEl, 'Imposta') || lines.some(line => line.tax));

  // Detect multi-currency: check AltriDatiGestionali with TipoDato=VALUTA
  // When present, the XML amounts are in EUR but the original amounts are in foreign currency.
  // Keep the document currency when its VAT has no equivalent in the original currency.
  let foreignCurrency: string | null = null;
  (riepilogoConIva ? [] : lineElementsArray).forEach((lineEl, idx) => {
    const altriDatiEls = figliXml(lineEl, 'AltriDatiGestionali');
    for (const dati of altriDatiEls) {
      const tipoDato = getText(dati, 'TipoDato');
      if (tipoDato === 'VALUTA') {
        const refText = getText(dati, 'RiferimentoTesto') || '';
        const refNum = getNumber(dati, 'RiferimentoNumero');
        // Extract currency code (e.g., "GBP - Importo originale: 100.00" → "GBP")
        const currMatch = refText.match(/^([A-Z]{3})/);
        if (currMatch) foreignCurrency = currMatch[1];
        // Replace line amounts with original foreign currency values
        if (refNum > 0 && lines[idx]) {
          const qty = lines[idx].quantity || 1;
          lines[idx] = { ...lines[idx], amount: refNum, singlePrice: refNum / qty };
        }
      }
    }
  });

  // Parse tax summary
  const taxSummary: TaxSummary = {
    taxPercentage: getNumber(riepilogo || bodyEl, 'AliquotaIVA'),
    taxAmount: importi?.imposta ?? getNumber(riepilogo || bodyEl, 'Imposta'),
    paymentAmount: importi?.imponibile ?? getNumber(riepilogo || bodyEl, 'ImponibileImporto'),
    legalRef: getText(riepilogo || bodyEl, 'RiferimentoNormativo'),
  };

  // Parse date
  const dataStr = getText(generalData || bodyEl, 'Data');
  const issueDate = dataStr ? parseDateLocal(normalizzaDataXml(dataStr) ?? dataStr) : new Date();

  // Le righe Pivella in valuta originale non usano le cifre del riepilogo EUR.
  const currency = foreignCurrency ?? importi?.divisa ?? getText(generalData || bodyEl, 'Divisa') ?? 'EUR';
  const importiInValuta = currency === importi?.divisa ? importi : undefined;
  const totalAmount = importiInValuta?.totale ?? lines.reduce((sum, l) => sum + l.amount, 0);
  if (foreignCurrency && !importiInValuta) {
    taxSummary.paymentAmount = totalAmount;
    taxSummary.taxAmount = 0;
  }

  // Parse causale (can be multiple)
  const causaleEls = figliXml(generalData, 'Causale');
  const description = causaleEls.map(el => el.textContent).join(' ').trim() || undefined;

  // Parse attachments
  const allegatoEls = figliXml(bodyEl, 'Allegati');
  const attachments = allegatoEls.length > 0
    ? allegatoEls.map(el => ({
        name: getText(el, 'NomeAttachment') || '',
        description: getText(el, 'DescrizioneAttachment') || '',
      }))
    : undefined;

  return {
    number: getText(generalData || bodyEl, 'Numero') || '',
    currency,
    totalAmount,
    issueDate,
    description,
    lines,
    taxSummary,
    payment,
    ...(otherPayments.length ? { otherPayments } : {}),
    rounding: importiInValuta?.arrotondamento,
    stampDuty: importi?.bollo,
    attachments,
  };
}

/**
 * Parse FatturaPA XML string into Invoice structure
 */
export function parseXmlToInvoice(xmlContent: string, parseDocument = (xml: string) => new DOMParser().parseFromString(xml, 'text/xml')): Invoice {
  const doc = parseDocument(xmlContent);

  // Check for parse errors
  const parseError = doc.getElementsByTagName('parsererror')[0];
  if (parseError) {
    throw new Error('Errore parsing XML: ' + parseError.textContent);
  }

  // Get header
  const header = figlioXml(doc.documentElement, 'FatturaElettronicaHeader');

  // Parse companies
  const invoicer = cedentePerCortesia(cedenteFromXml(doc.documentElement));
  const invoicee = parseCompany(figlioXml(header, 'CessionarioCommittente') || null);
  const thirdPartyEl = figlioXml(header, 'TerzoIntermediarioOSoggettoEmittente');
  const thirdParty = thirdPartyEl ? parseCompany(thirdPartyEl) : undefined;

  // Parse body (installments)
  const bodyElements = figliXml(doc.documentElement, 'FatturaElettronicaBody');
  const installments = bodyElements.map(parseInstallment);

  // If no body found, try to create one from the root
  if (installments.length === 0) {
    installments.push(parseInstallment(doc.documentElement));
  }

  return {
    invoicer,
    invoicee,
    thirdParty,
    installments,
  };
}

/**
 * Validate that an Invoice has minimum required data for PDF generation
 */
export function validateInvoice(invoice: Invoice): string[] {
  const errors: string[] = [];

  if (!invoice.invoicer.name && !invoice.invoicer.vat && !invoice.invoicer.taxCode) {
    errors.push('Mancano i dati del fornitore');
  }

  if (!invoice.invoicee.name && !invoice.invoicee.vat) {
    errors.push('Mancano i dati del cliente');
  }

  if (invoice.installments.length === 0) {
    errors.push('Nessuna fattura trovata nel file');
  }

  for (let i = 0; i < invoice.installments.length; i++) {
    const inst = invoice.installments[i];
    if (!inst.number) {
      errors.push(`Fattura ${i + 1}: manca il numero`);
    }
    if (inst.lines.length === 0) {
      errors.push(`Fattura ${i + 1}: nessuna riga`);
    }
  }

  return errors;
}
