import test from 'node:test';
import assert from 'node:assert/strict';
import { DOMParser } from '@xmldom/xmldom';
import { DEFAULT_CONFIG } from '../constants/fiscali';
import { parseFatturaXML } from '../utils/xmlParsing';
import { createEmptySnapshot, parseSyncFile } from '../sync/schema';
import { renderCourtesyPdf } from '../../../mcp/src/pdf';
import { processBatchXmlFiles } from '../utils/batchImport';
import { buildCourtesyInvoice, buildFatturaXMLData, completaCedenteCortesia } from '../fatturaDocumento';
import { cedenteDaProfilo } from '../cedente';
import { formatDate } from '../utils/dateHelpers';
import { generateFatturaXML, type FatturaXMLData } from '../xml/generator';
import { parseXmlToInvoice } from './xmlParser';

const parseDocument = (xml: string) => new DOMParser().parseFromString(xml, 'text/xml') as unknown as Document;
// xmldom non implementa querySelector. Adatta solo i selettori di tag discendenti
// usati dal parser contabile, mantenendo l'ordine del documento anche per le liste.
function parseDocumentForImport(xml: string): Document {
  function matches(el: Element, path: string[], root: Document | Element): boolean {
    if (el.tagName !== path[path.length - 1]) return false;
    let ancestor = el.parentNode;
    for (const tag of path.slice(0, -1).reverse()) {
      while (ancestor && ancestor !== root && ancestor.nodeName !== tag) ancestor = ancestor.parentNode;
      if (!ancestor || ancestor === root) return false;
      ancestor = ancestor.parentNode;
    }
    return true;
  }
  function querySelector(this: Document | Element, selectors: string): Element | null {
    const paths = selectors.split(',').map(s => s.trim().split(/\s+/));
    const match = Array.from(this.getElementsByTagName('*')).find(el => paths.some(path => matches(el, path, this)));
    return match ? Object.assign(match, { querySelector }) : null;
  }
  return Object.assign(parseDocument(xml), { querySelector });
}

async function importaPerCortesia(xml: string) {
  return processBatchXmlFiles([{ name: 'sintetica.xml', content: xml }], [], [],
    input => parseFatturaXML(input, parseDocumentForImport), null, parseDocument);
}

const parse = (xml: string) => parseXmlToInvoice(xml, parseDocument);
const data: FatturaXMLData = {
  emittente: { denominazione: 'Studio & C.', codiceFiscale: '01234567890', indirizzo: 'Via Roma', cap: '00100', comune: 'Roma', nazione: 'FR', email: 'doc@example.test' },
  partitaIva: '01234567890', partitaIvaPaese: 'IT', cliente: { denominazione: 'Cliente', partitaIva: '12345678901', nazione: 'IT', indirizzo: 'Via Milano', cap: '20100', comune: 'Milano' },
  numero: '42', data: '2026-11-30', righe: [{ descrizione: 'Servizio', quantita: 1, prezzoUnitario: 30 }],
};
const profilo = Object.freeze({ ...DEFAULT_CONFIG, partitaIva: data.partitaIva, iban: 'IT60X0542811101000000123456', courtesyInvoice: Object.freeze({ ...DEFAULT_CONFIG.courtesyInvoice!, email: 'profilo@example.test', phone: '+390611111' }) });

test('direct courtesy uses scoped XML issuer data and only fills missing contacts and a wholly missing bank without writes', () => {
  const before = JSON.stringify(profilo);
  const xml = generateFatturaXML(data);
  const documento = parse(xml);
  const bozza = completaCedenteCortesia(documento, profilo);
  assert.equal(bozza.invoicer.name, 'Studio & C.');
  assert.equal(bozza.invoicer.vat, data.partitaIva);
  assert.equal(bozza.invoicer.vatCountry, 'IT');
  assert.equal(bozza.invoicer.office?.country, 'FR');
  assert.deepEqual(bozza.invoicer.contacts, { email: 'doc@example.test', tel: '+390611111' });
  assert.equal(bozza.installments[0].payment?.iban, profilo.iban);
  assert.equal(documento.invoicer.contacts?.tel, undefined);
  assert.equal(documento.installments[0].payment, undefined);
  assert.equal(JSON.stringify(profilo), before);

  const withoutVat = xml.replace(/<IdFiscaleIVA>[\s\S]*?<\/IdFiscaleIVA>/, '');
  const soloCf = parse(withoutVat);
  assert.equal(soloCf.invoicer.taxCode, data.emittente.codiceFiscale);
  assert.equal(soloCf.invoicer.vat, '');
  assert.equal(soloCf.invoicer.vatCountry, undefined);
  assert.equal(completaCedenteCortesia(soloCf, profilo), soloCf);
});

test('direct courtesy preserves bank from the payment block, and checks every method of a body for fallback', () => {
  const xml = generateFatturaXML({ ...data, iban: 'GB33BUKB20201555555555', bic: 'BUKBGB22', beneficiario: 'Intestatario XML' });
  const paint = completaCedenteCortesia(parse(xml), { ...profilo, iban: undefined, sortCode: '123456', numeroConto: '11223344' });
  const p = paint.installments[0].payment;
  assert.deepEqual([p?.iban, p?.bic, p?.accountHolder, p?.sortCode, p?.accountNumber], ['GB33BUKB20201555555555', 'BUKBGB22', 'Intestatario XML', undefined, undefined]);
  const metodoCassa = xml.replace(/\s*<(?:Beneficiario|IBAN|BIC)>[^<]*<\/[^>]*>/g, '').replace('</DettaglioPagamento>', '</DettaglioPagamento><DettaglioPagamento><ModalitaPagamento>MP01</ModalitaPagamento><ImportoPagamento>0.00</ImportoPagamento></DettaglioPagamento>');
  assert.equal(completaCedenteCortesia(parse(metodoCassa), profilo).installments[0].payment?.iban, undefined);
  const contoSoloIntestatario = xml.replace(/<(?:IBAN|BIC)>[^<]*<\/[^>]*>/g, '');
  const profiloConAlias = { ...profilo, iban: undefined, courtesyInvoice: { ...profilo.courtesyInvoice, iban: profilo.iban } };
  const conto = completaCedenteCortesia(parse(contoSoloIntestatario), profiloConAlias).installments[0].payment;
  assert.deepEqual([conto?.accountHolder, conto?.iban], ['Intestatario XML', undefined]);
});

test('direct courtesy uses complete fiscal summaries without counting stamp duty twice or using the first payment as the total', () => {
  const xml = generateFatturaXML({ ...data, iban: profilo.iban, importoPagamentoEUR: 60, righe: [{ descrizione: 'Servizio', quantita: 1, prezzoUnitario: 100 }] });
  const conIva = xml.replace('<Imposta>0.00</Imposta>', '<Imposta>22.00</Imposta>');
  const senzaTotale = conIva.replace(/<ImportoTotaleDocumento>[^<]+<\/ImportoTotaleDocumento>/, '');
  assert.equal(parse(senzaTotale).installments[0].totalAmount, 122);
  const riepilogo = (imponibile: string, imposta: string) => `<DatiRiepilogo><AliquotaIVA>22.00</AliquotaIVA><Arrotondamento>0.07</Arrotondamento><ImponibileImporto>${imponibile}</ImponibileImporto><Imposta>${imposta}</Imposta></DatiRiepilogo>`;
  const piuRate = senzaTotale
    .replace(/<DatiRiepilogo>[\s\S]*?<\/DatiRiepilogo>/, riepilogo('60.00', '13.20') + riepilogo('40.00', '8.80'))
    .replace('</DettaglioPagamento>', '</DettaglioPagamento><DettaglioPagamento><ModalitaPagamento>MP05</ModalitaPagamento><ImportoPagamento>62.00</ImportoPagamento></DettaglioPagamento>');
  const [inst] = parse(piuRate).installments;
  assert.deepEqual([inst.totalAmount, inst.taxSummary.paymentAmount, inst.taxSummary.taxAmount, inst.stampDuty, inst.payment?.amount, inst.otherPayments?.[0].amount], [122, 100, 22, 2, 60, 62]);
  const arrotondato = piuRate.replace('</DatiGeneraliDocumento>', '<Arrotondamento>-0.04</Arrotondamento></DatiGeneraliDocumento>');
  assert.equal(parse(arrotondato).installments[0].totalAmount, 121.96);
  assert.equal(parse(arrotondato.replace('<Arrotondamento>-0.04</Arrotondamento>', '<ImportoTotaleDocumento>120.00</ImportoTotaleDocumento><Arrotondamento>-0.04</Arrotondamento>')).installments[0].totalAmount, 120);
  assert.equal(parse(piuRate.replace('<Imposta>8.80</Imposta>', '')).installments[0].totalAmount, 100);
});

test('real XML import and sync round trip to direct and archived PDFs with VAT, rounding and no expressed total', async () => {
  const xml = generateFatturaXML({ ...data, iban: profilo.iban, importoPagamentoEUR: 122.01, righe: [{ descrizione: 'Servizio', quantita: 1, prezzoUnitario: 100 }] })
    .replace('<RegimeFiscale>RF19</RegimeFiscale>', '<RegimeFiscale>RF01</RegimeFiscale>')
    .replace(/<DatiBollo>[\s\S]*?<\/DatiBollo>/, '')
    .replace('<ImportoTotaleDocumento>100.00</ImportoTotaleDocumento>', '<Arrotondamento>0.01</Arrotondamento>')
    .replace(/<AliquotaIVA>0\.00<\/AliquotaIVA>/g, '<AliquotaIVA>22.00</AliquotaIVA>')
    .replace(/<Natura>N2\.2<\/Natura>/g, '')
    .replace('<Imposta>0.00</Imposta>', '<Imposta>22.00</Imposta>')
    .replace(/<RiferimentoNormativo>[^<]+<\/RiferimentoNormativo>/, '');
  const result = await importaPerCortesia(xml);
  assert.equal(result.summary.imported, 1);
  const fattura = { ...result.newFatture[0], userId: 'u1' };
  assert.equal(fattura.importo, 100);
  assert.equal(fattura.dataIncasso, data.data);
  assert.equal(fattura.righe, undefined);
  assert.deepEqual(fattura.riepilogoMonetarioXml, { divisa: 'EUR', totale: 122.01, imponibile: 100, imposta: 22, arrotondamento: 0.01 });

  // Un secondo corpo non partecipa al riepilogo del record importato.
  const body = xml.match(/<FatturaElettronicaBody>[\s\S]*?<\/FatturaElettronicaBody>/)![0];
  const multiplo = xml.replace('</ns2:FatturaElettronica>', `${body.replace('<Imposta>22.00</Imposta>', '<Imposta>5.00</Imposta>')}</ns2:FatturaElettronica>`);
  assert.deepEqual((await importaPerCortesia(multiplo)).newFatture[0].riepilogoMonetarioXml, fattura.riepilogoMonetarioXml);
  assert.deepEqual(parse(multiplo).installments.map(i => i.totalAmount), [122.01, 105.01]);

  const stamp = { now: '2026-12-01T00:00:00.000Z', writer: { kind: 'app' as const, id: 'test' } };
  const snapshot = createEmptySnapshot(stamp);
  snapshot.fatture.push(fattura);
  const saved = parseSyncFile(JSON.stringify(snapshot), stamp).snapshot.fatture[0];
  const direct = parse(xml);
  const archived = buildCourtesyInvoice(saved, undefined, profilo);
  assert.equal(direct.installments[0].lines[0].tax, 22);
  assert.equal(archived.installments[0].lines[0].tax, undefined);
  for (const invoice of [direct, archived]) {
    const [inst] = invoice.installments;
    assert.deepEqual([inst.currency, inst.totalAmount, inst.taxSummary.paymentAmount, inst.taxSummary.taxAmount, inst.rounding, inst.stampDuty], ['EUR', 122.01, 100, 22, 0.01, undefined]);
    assert.deepEqual([inst.payment?.amount, inst.payment?.currency, inst.payment?.iban], [122.01, 'EUR', profilo.iban]);
    assert.equal((await renderCourtesyPdf(invoice, { locale: 'it' })).subarray(0, 4).toString(), '%PDF');
  }
});

test('archived courtesy uses the taxable base for a fallback line; taxable foreign lines stay in the document currency', async () => {
  const xml = generateFatturaXML({ ...data, iban: profilo.iban, importoPagamentoEUR: 122, valuta: 'GBP', tassoCambio: 0.5, righe: [{ descrizione: 'Servizio', quantita: 1, prezzoUnitario: 50 }] })
    .replace(/<AliquotaIVA>0\.00<\/AliquotaIVA>/g, '<AliquotaIVA>22.00</AliquotaIVA>')
    .replace(/<Natura>N2\.2<\/Natura>/g, '')
    .replace(/<DatiBollo>[\s\S]*?<\/DatiBollo>/, '')
    .replace('<Imposta>0.00</Imposta>', '<Imposta>22.00</Imposta>')
    .replace('<ImportoTotaleDocumento>100.00</ImportoTotaleDocumento>', '<ImportoTotaleDocumento>122.00</ImportoTotaleDocumento>');
  const { newFatture: [f] } = await importaPerCortesia(xml);
  assert.equal(f.importo, 122);
  assert.equal(f.righe, undefined);
  for (const doc of [parse(xml), buildCourtesyInvoice({ ...f, userId: 'u1' }, undefined, profilo)]) {
    const [i] = doc.installments;
    assert.deepEqual([i.currency, i.lines[0].amount, i.taxSummary.paymentAmount, i.taxSummary.taxAmount, i.totalAmount], ['EUR', 100, 100, 22, 122]);
    assert.deepEqual([i.payment?.amount, i.payment?.currency], [122, 'EUR']);
  }
});

test('ambiguous documentary payment methods and invalid IBANs cannot become export or profile bank instructions', async () => {
  const xml = generateFatturaXML({ ...data, iban: profilo.iban });
  for (const modalita of ['MP05', 'MP01']) {
    const seconda = modalita === 'MP05' ? 'MP01' : 'MP05';
    const ambiguo = xml.replace('<ModalitaPagamento>MP05</ModalitaPagamento>', `<ModalitaPagamento>${modalita}</ModalitaPagamento><ModalitaPagamento>${seconda}</ModalitaPagamento>`);
    for (const input of [ambiguo, ambiguo.replace(/<IBAN>[^<]+<\/IBAN>/, '')]) {
      const { newFatture: [f], newClienti: [c], cedentiValidi } = await importaPerCortesia(input);
      assert.deepEqual(cedentiValidi, []);
      const output = generateFatturaXML(buildFatturaXMLData({ ...f, userId: 'u1' }, { ...c, userId: 'u1' }, profilo));
      assert.doesNotMatch(output, /<DatiPagamento>/);
      const iban = input.includes('<IBAN>') ? profilo.iban : undefined;
      for (const doc of [completaCedenteCortesia(parse(input), profilo), buildCourtesyInvoice({ ...f, userId: 'u1' }, undefined, profilo)]) {
        assert.equal(doc.installments[0].payment?.method, undefined);
        assert.equal(doc.installments[0].payment?.iban, iban);
      }
    }
  }
  for (const input of [
    xml.replace(/<IBAN>[^<]+<\/IBAN>/, '<IBAN>ERR</IBAN>'),
    xml.replace(/<IBAN>[^<]+<\/IBAN>/, '<IBAN>GB34BUKB20201555555555</IBAN>'),
    xml.replace('</IBAN>', '</IBAN><BIC>ERR</BIC>'),
  ]) {
    const { newFatture: [f], newClienti: [c], cedentiValidi } = await importaPerCortesia(input);
    assert.deepEqual(cedentiValidi, []);
    assert.doesNotMatch(generateFatturaXML(buildFatturaXMLData({ ...f, userId: 'u1' }, { ...c, userId: 'u1' }, profilo)), /<DatiPagamento>/);
  }
});

test('duplicate documentary bank fields neither choose an arbitrary value nor permit profile fallback', async () => {
  const conIban = generateFatturaXML({ ...data, iban: 'GB33BUKB20201555555555' });
  const senzaIban = conIban.replace(/<IBAN>[^<]+<\/IBAN>/, '');
  const campi = [
    ['Beneficiario', 'accountHolder', 'Alfa', 'Beta'], ['IstitutoFinanziario', 'bank', 'Banca A', 'Banca B'],
    ['ABI', 'abi', '01234', '43210'], ['CAB', 'cab', '12345', '54321'], ['BIC', 'bic', 'BUKBGB22', 'NWBKGB2L'],
    ['IBAN', 'iban', 'GB33BUKB20201555555555', 'IT60X0542811101000000123456'],
  ] as const;
  for (const [tag, key, primo, secondo] of campi) {
    for (const base of tag === 'IBAN' ? [senzaIban] : [conIban, senzaIban]) {
      for (const [a, b] of [[primo, secondo], [secondo, primo]]) {
        const input = base.replace('</DettaglioPagamento>', `<${tag}>${a}</${tag}><${tag}>${b}</${tag}></DettaglioPagamento>`);
        const { newFatture: [f], newClienti: [c] } = await importaPerCortesia(input);
        const archiviata = { ...f, userId: 'u1' };
        for (const doc of [completaCedenteCortesia(parse(input), profilo), buildCourtesyInvoice(archiviata, undefined, profilo)]) {
          assert.equal(doc.installments[0].payment?.method, 'MP05', tag);
          assert.equal(doc.installments[0].payment?.coordinateNonVerificabili, true, tag);
          assert.equal(doc.installments[0].payment?.[key], undefined, tag);
          assert.equal(doc.installments[0].payment?.iban, base === conIban ? 'GB33BUKB20201555555555' : undefined, tag);
        }
        assert.doesNotMatch(generateFatturaXML(buildFatturaXMLData(archiviata, { ...c, userId: 'u1' }, profilo)), /<DatiPagamento>/, tag);
      }
    }
  }
});

test('real XML import keeps original GBP lines and the exact EUR bank instruction in direct and archived PDFs', async () => {
  const xml = generateFatturaXML({ ...data, iban: profilo.iban, valuta: 'GBP', tassoCambio: 0.5, righe: [{ descrizione: 'Servizio', quantita: 1, prezzoUnitario: 50 }], importoPagamentoEUR: 97.13 });
  const result = await importaPerCortesia(xml);
  const fattura = { ...result.newFatture[0], userId: 'u1' };
  const cliente = { ...result.newClienti[0], userId: 'u1' };
  assert.equal(result.summary.imported, 1);
  assert.equal(fattura.importo, 100);
  assert.equal(fattura.riepilogoMonetarioXml?.totale, 100);
  for (const invoice of [parse(xml), buildCourtesyInvoice(fattura, cliente, profilo)]) {
    const [inst] = invoice.installments;
    assert.deepEqual([inst.currency, inst.totalAmount, inst.lines[0].amount, inst.taxSummary.paymentAmount, inst.taxSummary.taxAmount], ['GBP', 50, 50, 50, 0]);
    assert.deepEqual([inst.payment?.amount, inst.payment?.currency, inst.payment?.iban], [97.13, 'EUR', profilo.iban]);
    assert.equal((await renderCourtesyPdf(invoice, { locale: 'it' })).subarray(0, 4).toString(), '%PDF');
  }
});

test('direct and native archived courtesy agree on XML payment amount, currency and calendar date', () => {
  const config = { ...profilo, emittente: data.emittente as NonNullable<typeof profilo.emittente> };
  const cliente = { id: 'c1', userId: 'u1', nome: data.cliente.denominazione!, ...data.cliente };
  const fattura = { id: 'f1', userId: 'u1', clienteId: 'c1', clienteNome: cliente.nome, data: data.data, numero: '42', importo: 100, importoValuta: 50, valuta: 'GBP', tassoCambio: 0.5, righe: [{ descrizione: 'Servizio', quantita: 1, prezzoUnitario: 50 }], cedente: cedenteDaProfilo(config) };
  const changedProfile = { ...config, iban: 'GB33BUKB20201555555555' };
  const xml = generateFatturaXML(buildFatturaXMLData(fattura, cliente, changedProfile));
  for (const { installments: [inst] } of [parse(xml), buildCourtesyInvoice(fattura, cliente, changedProfile)]) {
    assert.deepEqual([inst.totalAmount, inst.currency, inst.lines[0].amount], [50, 'GBP', 50]);
    const payment = inst.payment!;
    assert.deepEqual([payment.amount, payment.currency, payment.iban, formatDate(payment.regularPaymentDate!)], [100, 'EUR', profilo.iban, data.data]);
  }
  const pdfOnly = { ...fattura, cedente: cedenteDaProfilo({ ...config, iban: undefined, sortCode: '123456', numeroConto: '11223344' }) };
  for (const f of [pdfOnly, { ...fattura, cedente: undefined }]) {
    const payment = buildCourtesyInvoice(f, cliente, config).installments[0].payment;
    assert.deepEqual([payment?.amount, payment?.currency, payment?.regularPaymentDate], [50, undefined, undefined]);
  }
});

test('direct and archived courtesy do not trust an ambiguous VAT path in either order', async () => {
  const xml = generateFatturaXML({ ...data, iban: 'GB33BUKB20201555555555' });
  for (const tag of ['FatturaElettronicaHeader', 'CedentePrestatore', 'DatiAnagrafici', 'IdFiscaleIVA', 'IdPaese', 'IdCodice']) {
    // IdPaese/IdCodice also appear in DatiTrasmissione; mutate only the supplier.
    const scope = tag === 'FatturaElettronicaHeader' ? 0 : xml.indexOf('<CedentePrestatore>');
    const re = new RegExp(`<${tag}>[\\s\\S]*?<\\/${tag}>`);
    const originale = xml.slice(scope).match(re)![0];
    const altro = originale.replace(data.partitaIva, '11122233344').replace(/^<IdPaese>IT<\/IdPaese>$/, '<IdPaese>FR</IdPaese>');
    for (const coppia of [originale + altro, altro + originale]) {
      const input = xml.slice(0, scope) + xml.slice(scope).replace(re, coppia);
      const { newFatture, newClienti, cedentiValidi } = await importaPerCortesia(input);
      const cliente = { ...newClienti[0], userId: 'u1' };
      const fattura = { ...newFatture[0], userId: 'u1' };
      assert.throws(() => buildFatturaXMLData(fattura, cliente, profilo), /Partita IVA del documento non è verificabile/);
      assert.deepEqual(cedentiValidi, []);
      const direct = parse(input);
      assert.equal(completaCedenteCortesia(direct, profilo), direct);
      const archived = buildCourtesyInvoice({ ...newFatture[0], userId: 'u1' }, undefined, profilo);
      for (const doc of [direct, archived]) {
        assert.equal(doc.invoicer.name, data.emittente.denominazione, tag);
        assert.equal(doc.invoicer.contacts?.email, data.emittente.email, tag);
        assert.equal(doc.invoicer.contacts?.tel, undefined, tag);
        assert.equal(doc.installments[0].payment?.iban, 'GB33BUKB20201555555555', tag);
      }
      const senzaCoordinate = parse(input.replace(/<IBAN>[^<]+<\/IBAN>/, ''));
      assert.equal(completaCedenteCortesia(senzaCoordinate, profilo).installments[0].payment?.iban, undefined, tag);
    }
  }
});

test('XML reconstruction requires a unique documentary RF19 even when the matching profile is complete', async () => {
  const xml = generateFatturaXML(data);
  for (const regime of ['', '<RegimeFiscale>RF19</RegimeFiscale><RegimeFiscale>RF01</RegimeFiscale>']) {
    const { newFatture, newClienti, cedentiValidi } = await importaPerCortesia(xml.replace('<RegimeFiscale>RF19</RegimeFiscale>', regime));
    const fattura = { ...newFatture[0], userId: 'u1' };
    const cliente = { ...newClienti[0], userId: 'u1' };
    const config = { ...profilo, emittente: data.emittente as NonNullable<typeof profilo.emittente> };
    assert.deepEqual(cedentiValidi, []);
    assert.throws(() => buildFatturaXMLData(fattura, cliente, config), /non prova il regime fiscale RF19/);
    assert.equal(buildCourtesyInvoice(fattura, cliente, config).invoicer.name, data.emittente.denominazione);
  }
});

for (const valuta of ['EUR', 'GBP']) test(`direct and archived courtesy preserve each installment and the payment currency (${valuta})`, async () => {
  const xml = generateFatturaXML({ ...data, iban: 'GB33BUKB20201555555555', beneficiario: 'Conto A', valuta, tassoCambio: valuta === 'GBP' ? 0.5 : undefined })
    .replace(/<ImportoPagamento>[^<]*<\/ImportoPagamento>/, '<ImportoPagamento>10.00</ImportoPagamento>');
  const multiple = xml.replace('</DettaglioPagamento>', '</DettaglioPagamento><DettaglioPagamento><Beneficiario>Conto B</Beneficiario><ModalitaPagamento>MP05</ModalitaPagamento><ImportoPagamento>20.00</ImportoPagamento><IBAN>IT60X0542811101000000123456</IBAN></DettaglioPagamento>');
  const unreadable = multiple.replace('<ImportoPagamento>20.00</ImportoPagamento>', '<ImportoPagamento>20x</ImportoPagamento>');
  for (const [input, otherAmount] of [[xml, undefined], [multiple, 20], [unreadable, undefined]] as const) {
    const { newFatture } = await processBatchXmlFiles([{ name: 'synthetic.xml', content: input }], [], [], () => ({ numero: data.numero, data: data.data, clienteNome: data.cliente.denominazione, importo: valuta === 'GBP' ? 60 : 30 }), null, parseDocument);
    const archived = buildCourtesyInvoice({ ...newFatture[0], userId: 'u1' }, undefined, profilo);
    const direct = parse(input);
    for (const { installments: [inst] } of [archived, direct]) {
      assert.equal(inst.currency, valuta);
      assert.equal(inst.totalAmount, 30);
      assert.deepEqual([inst.payment?.amount, inst.payment?.currency, inst.payment?.accountHolder, inst.payment?.iban], [10, 'EUR', 'Conto A', 'GB33BUKB20201555555555']);
      if (input === xml) assert.equal(inst.otherPayments, undefined);
      else assert.deepEqual(inst.otherPayments?.map(p => [p.amount, p.currency, p.accountHolder, p.iban]), [[otherAmount, 'EUR', 'Conto B', 'IT60X0542811101000000123456']]);
    }
  }
});
