import test from 'node:test';
import assert from 'node:assert/strict';

import { DEFAULT_CONFIG } from './constants/fiscali';
import type { Cliente, Config, Fattura } from '../types';
import { buildCourtesyInvoice, buildFatturaXMLData, buildPdfOptions, clienteXMLData, completaCedenteCortesia, datiCedenteXML, righeOrFallback } from './fatturaDocumento';
import { cedenteDaProfilo, nomeCedente } from './cedente';
import { generateFatturaXML, problemiCedenteXML, DatiEmittenteMancantiError, SedeClienteNonValidaError } from './xml/generator';

const config: Config = {
  ...DEFAULT_CONFIG, id: 'config_u1', userId: 'u1', partitaIva: '01234567890', iban: 'IT60X0542811101000000123456',
  valute: [{ codice: 'EUR', simbolo: '€' }, { codice: 'GBP', simbolo: '£' }],
  emittente: { codiceFiscale: 'RSSMRA80A01H501U', nome: 'Mario', cognome: 'Rossi', indirizzo: 'Via Roma', numeroCivico: '1', cap: '00100', comune: 'Roma', provincia: 'RM', nazione: 'IT' },
  courtesyInvoice: { ...DEFAULT_CONFIG.courtesyInvoice!, primaryColor: '#112233', textColor: '#000000', locale: 'en', includeFooter: false, logoBase64: 'data:image/png;base64,AAAA' },
};
const cliente: Cliente = { id: 'c1', userId: 'u1', nome: 'Acme Srl', piva: '09876543210', indirizzo: 'Via Milano', numeroCivico: '2', cap: '20100', comune: 'Milano', provincia: 'MI', nazione: 'IT' };
const conRighe: Fattura = { id: 'f1', userId: 'u1', numero: '07', data: '2026-03-10', clienteId: 'c1', clienteNome: 'Acme Srl', importo: 1000, valuta: 'EUR', valutaSimbolo: '€', righe: [{ descrizione: 'Sviluppo', quantita: 2, prezzoUnitario: 500 }] };
const senzaRighe: Fattura = { id: 'f2', userId: 'u1', numero: '08', data: '2026-03-11', clienteId: 'c1', clienteNome: 'Acme Srl', importo: 50 };
const gbp: Fattura = { id: 'f3', userId: 'u1', numero: '09', data: '2026-04-01', clienteId: 'c1', clienteNome: 'Acme Srl', importo: 1190.48, importoValuta: 1000, valuta: 'GBP', valutaSimbolo: '£', tassoCambio: 0.84, dataCambio: '2026-03-31', righe: [{ descrizione: 'Workshop', quantita: 1, prezzoUnitario: 1000 }] };

test('righeOrFallback returns saved righe or a single line with the original-currency total', () => {
  assert.deepEqual(righeOrFallback(conRighe), { righe: conRighe.righe, fallback: false });
  assert.deepEqual(righeOrFallback(senzaRighe), { righe: [{ descrizione: 'Prestazione professionale', quantita: 1, prezzoUnitario: 50 }], fallback: true });
  const { righe, ...gbpSenza } = gbp;
  assert.deepEqual(righeOrFallback(gbpSenza).righe, [{ descrizione: 'Prestazione professionale', quantita: 1, prezzoUnitario: 1000 }]);
  assert.ok(righe);
});

test('clienteXMLData maps the anagrafica and falls back to the saved name', () => {
  assert.deepEqual(clienteXMLData(cliente, 'x'), { denominazione: 'Acme Srl', partitaIva: '09876543210', nazione: 'IT', indirizzo: 'Via Milano', numeroCivico: '2', cap: '20100', comune: 'Milano', provincia: 'MI' });
  assert.deepEqual(clienteXMLData(undefined, 'Cliente sparito'), { denominazione: 'Cliente sparito', nazione: '' });
});

test('CodiceDestinatario uses the cliente SDI code, 0000000 without it', () => {
  const conSdi = generateFatturaXML(buildFatturaXMLData(conRighe, { ...cliente, codiceDestinatario: 'abc1234' }, config));
  assert.match(conSdi, /<CodiceDestinatario>ABC1234<\/CodiceDestinatario>/);
  const senzaSdi = generateFatturaXML(buildFatturaXMLData(conRighe, cliente, config));
  assert.match(senzaSdi, /<CodiceDestinatario>0000000<\/CodiceDestinatario>/);
});

test('problemiCedenteXML lists the missing fields', () => {
  const campi = (cfg: Config | null) => problemiCedenteXML(datiCedenteXML(cedenteDaProfilo(cfg))).map(p => p.campo);
  assert.deepEqual(campi(config), []);
  assert.deepEqual(campi({ ...config, partitaIva: '', emittente: { ...config.emittente!, codiceFiscale: '', comune: '' } }), ['partitaIva', 'emittente.codiceFiscale', 'emittente.comune']);
  assert.ok(campi(null).length > 0);
});

test('buildFatturaXMLData carries righe, iban, currency and exchange date', () => {
  const eur = buildFatturaXMLData(conRighe, cliente, config);
  assert.equal(eur.numero, '07');
  assert.equal(eur.iban, config.iban);
  assert.equal(eur.beneficiario, 'Mario Rossi');
  assert.equal(eur.valuta, undefined);
  const g = buildFatturaXMLData(gbp, cliente, config);
  assert.equal(g.valuta, 'GBP');
  assert.equal(g.tassoCambio, 0.84);
  assert.equal(g.dataCambio, '2026-03-31');
  const xml = generateFatturaXML(g);
  assert.match(xml, /<ImportoTotaleDocumento>1190\.48<\/ImportoTotaleDocumento>/);
  assert.match(xml, /<RiferimentoData>2026-03-31<\/RiferimentoData>/);
});

test('buildFatturaXMLData throws DatiEmittenteMancantiError when the emittente is incomplete', () => {
  assert.throws(() => buildFatturaXMLData(conRighe, cliente, { ...config, partitaIva: '' }), (e: unknown) => e instanceof DatiEmittenteMancantiError && e.campi.includes('partitaIva'));
});

test('buildCourtesyInvoice builds lines, stamp duty over 77.47 EUR and payment', () => {
  const inv = buildCourtesyInvoice(conRighe, cliente, config);
  const inst = inv.installments[0];
  assert.equal(inv.invoicee.name, 'Acme Srl');
  assert.equal(inv.invoicer.vat, '01234567890');
  assert.equal(inst.number, '07');
  assert.equal(inst.currency, 'EUR');
  assert.equal(inst.totalAmount, 1000);
  assert.equal(inst.stampDuty, 2);
  assert.deepEqual(inst.lines.map((l) => [l.description, l.quantity, l.singlePrice, l.amount, l.tax]), [['Sviluppo', 2, 500, 1000, 0]]);
  assert.equal(inst.payment?.iban, config.iban);
  assert.equal(buildCourtesyInvoice(senzaRighe, cliente, config).installments[0].stampDuty, undefined);
  const g = buildCourtesyInvoice(gbp, cliente, config).installments[0];
  assert.equal(g.currency, 'GBP');
  assert.equal(g.totalAmount, 1000);
  assert.equal(g.stampDuty, 2);
});

test('buildCourtesyInvoice carries non-IBAN bank details, also without an IBAN', () => {
  const uk: Config = { ...config, iban: undefined, intestatarioConto: 'Mario Rossi', bic: 'BARCGB22', sortCode: '20-00-00', numeroConto: '55779911' };
  const p = buildCourtesyInvoice(conRighe, cliente, uk).installments[0].payment;
  assert.deepEqual(
    [p?.iban, p?.accountHolder, p?.bic, p?.sortCode, p?.accountNumber, p?.amount],
    [undefined, 'Mario Rossi', 'BARCGB22', '20-00-00', '55779911', 1000],
  );
  const nessuno: Config = { ...config, iban: undefined, courtesyInvoice: { ...config.courtesyInvoice!, iban: undefined } };
  assert.equal(buildCourtesyInvoice(conRighe, cliente, nessuno).installments[0].payment, undefined);
});

test('completaCedenteCortesia adds a bank as a group and only for the same verifiable VAT identity', () => {
  const uk: Config = { ...config, intestatarioConto: 'Mario Rossi', bic: 'BARCGB22', sortCode: '20-00-00', numeroConto: '55779911', emittente: { ...config.emittente!, telefono: '+390612345', email: 'profilo@example.test' } };
  const base = buildCourtesyInvoice({ ...conRighe, cedente: { source: 'xml', partitaIva: config.partitaIva, partitaIvaPaese: 'IT', emittente: { email: 'originale@example.test' } } }, cliente, { ...config, iban: undefined });
  const { invoicer, installments: [rata] } = base;
  const conXmlIban = { ...base, installments: [{ ...rata, payment: { amount: 1000, iban: 'IT00XML', bank: 'Banca XML' } }] };
  const riempita = completaCedenteCortesia(conXmlIban, uk);
  assert.deepEqual(riempita.installments, conXmlIban.installments);
  assert.deepEqual(riempita.invoicer.contacts, { tel: '+390612345', email: 'originale@example.test' });
  assert.equal(riempita.invoicer.name, '');
  assert.equal(riempita.invoicer.office?.address, undefined);
  const vuota = completaCedenteCortesia(base, uk);
  assert.equal(vuota.installments[0].payment?.iban, uk.iban);
  assert.equal(vuota.installments[0].payment?.sortCode, uk.sortCode);
  for (const nonCompatibile of [{ ...invoicer, vatCountry: 'FR' }, { ...invoicer, vatCountry: undefined }, { ...invoicer, vat: '11122233344' }, { ...invoicer, vat: '', taxCode: config.partitaIva }]) {
    const doc = { ...base, invoicer: nonCompatibile };
    assert.equal(completaCedenteCortesia(doc, uk), doc);
  }
  const prima = { amount: 30, method: 'MP05', currency: 'EUR', regularPaymentDate: new Date(2026, 2, 20, 12) };
  const seconda = { ...prima, amount: 970, regularPaymentDate: new Date(2026, 3, 12, 12) };
  const senzaCoordinate = { ...base, installments: [{ ...rata, payment: prima, otherPayments: [seconda] }] };
  const [aggiunta] = completaCedenteCortesia(senzaCoordinate, uk).installments;
  assert.deepEqual([aggiunta.payment!, ...aggiunta.otherPayments!].map(p => [p.iban, p.sortCode, p.amount, p.currency, p.regularPaymentDate]), [prima, seconda].map(p => [uk.iban, uk.sortCode, p.amount, p.currency, p.regularPaymentDate]));
  assert.equal('iban' in prima || 'iban' in seconda, false);
  for (const otherPayment of [{ ...seconda, method: 'MP01' }, { ...seconda, iban: 'GB33BUKB20201555555555' }]) {
    const doc = { ...base, installments: [{ ...rata, payment: prima, otherPayments: [otherPayment] }] };
    assert.deepEqual(completaCedenteCortesia(doc, uk).installments, doc.installments);
  }
  for (const p of [{ method: 'MP01' }, { method: 'MP19' }, { abi: '02008' }, { accountHolder: 'Intestatario documento' }, { bic: 'XXXXITMM' }]) {
    const doc = { ...base, installments: [{ ...rata, payment: { amount: 1000, ...p } }] };
    assert.deepEqual(completaCedenteCortesia(doc, uk).installments, doc.installments);
  }
});

test('the XML carries the BIC right after the IBAN, and only with an IBAN', () => {
  const xml = generateFatturaXML(buildFatturaXMLData(conRighe, cliente, { ...config, iban: 'GB33BUKB20201555555555', bic: 'BUKBGB22' }));
  assert.match(xml, /<IBAN>GB33BUKB20201555555555<\/IBAN>\s*<BIC>BUKBGB22<\/BIC>/);
  assert.doesNotMatch(generateFatturaXML(buildFatturaXMLData(conRighe, cliente, config)), /<BIC>/);
  assert.doesNotMatch(generateFatturaXML(buildFatturaXMLData(conRighe, cliente, { ...config, iban: undefined, bic: 'BUKBGB22' })), /<BIC>/);
});

test('the XML follows the XSD order: Causale after ImportoTotaleDocumento', () => {
  const xml = generateFatturaXML(buildFatturaXMLData(gbp, cliente, config));
  assert.match(xml, /<ImportoTotaleDocumento>[^<]*<\/ImportoTotaleDocumento>\s*<Causale>/);
});

test('the XML keeps text within Latin-1 as the XSD requires', () => {
  const f: Fattura = { ...conRighe, righe: [{ descrizione: '19/06/2026 — The Paddock, “Ringmore” – 5€ … ok àèé', quantita: 1, prezzoUnitario: 10 }] };
  const xml = generateFatturaXML(buildFatturaXMLData(f, cliente, config));
  assert.match(xml, /<Descrizione>19\/06\/2026 - The Paddock, &quot;Ringmore&quot; - 5EUR \.\.\. ok àèé<\/Descrizione>/);
  assert.doesNotMatch(xml, /[^\u0000-\u00ff]/);
});

test('F3: buildCourtesyInvoice totals fractional lines like fatturaPreview and generateFatturaXML (aggregate rounding)', () => {
  const f: Fattura = { id: 'f4', userId: 'u1', numero: '10', data: '2026-04-02', clienteId: 'c1', clienteNome: 'Acme Srl', importo: 0.67, righe: [{ descrizione: 'A', quantita: 0.33, prezzoUnitario: 1.01 }, { descrizione: 'B', quantita: 0.33, prezzoUnitario: 1.01 }] };
  const inv = buildCourtesyInvoice(f, cliente, config);
  const inst = inv.installments[0];
  assert.equal(inst.totalAmount, 0.67);
  assert.equal(inst.payment?.amount, 0.67);
  assert.equal(inst.taxSummary.paymentAmount, 0.67);
  const xml = generateFatturaXML(buildFatturaXMLData(f, cliente, config));
  assert.match(xml, /<ImponibileImporto>0\.67</);
});

test('buildPdfOptions reads the courtesy settings and allows a locale override', () => {
  const o = buildPdfOptions(config);
  assert.equal(o.colors?.primary, '#112233');
  assert.equal(o.locale, 'en');
  assert.equal(o.footer, false);
  assert.equal(o.logoSrc, 'data:image/png;base64,AAAA');
  assert.deepEqual(o.currencyMap, { EUR: '€', GBP: '£' });
  assert.equal(buildPdfOptions(config, { locale: 'it' }).locale, 'it');
});

test('the profile snapshot used by the summary is the cedente serialized by both XML paths', () => {
  const before = { ...config, iban: 'GB33BUKB20201555555555', bic: 'BUKBGB22', emittente: { ...config.emittente!, denominazione: 'Studio & C.', nome: '', cognome: '', numeroCivico: ' ', provincia: '', telefono: '+390612345', email: 'studio@example.test' } };
  const cedente = cedenteDaProfilo(before);
  const riepilogo = datiCedenteXML(cedente);
  assert.equal(nomeCedente(riepilogo.emittente), 'Studio & C.');
  const legacyAfter = { ...config, partitaIva: '02345678901', emittente: { ...config.emittente!, denominazione: 'Studio nuovo' } };
  const nuovo = generateFatturaXML({ ...buildFatturaXMLData(conRighe, cliente, before), ...riepilogo });
  const saved = { ...conRighe, cedente: JSON.parse(JSON.stringify(cedente)) };
  const archivio = generateFatturaXML(buildFatturaXMLData(saved, cliente, legacyAfter));
  for (const xml of [nuovo, archivio]) {
    const blocco = xml.match(/<CedentePrestatore>([\s\S]*?)<\/CedentePrestatore>/)?.[1] ?? '';
    assert.match(blocco, /<Denominazione>Studio &amp; C\.<\/Denominazione>/);
    assert.match(blocco, /<Telefono>\+390612345<\/Telefono>\s*<Email>studio@example.test<\/Email>/);
    assert.match(blocco, /<IdPaese>IT<\/IdPaese>\s*<IdCodice>01234567890<\/IdCodice>/);
    assert.doesNotMatch(blocco, /<Nome>|<Cognome>|<NumeroCivico>|<Provincia>/);
    assert.match(xml, /<IBAN>GB33BUKB20201555555555<\/IBAN>\s*<BIC>BUKBGB22<\/BIC>/);
    assert.doesNotMatch(xml, /<Beneficiario>/);
  }
  const pdf = buildCourtesyInvoice(saved, cliente, legacyAfter);
  assert.equal(pdf.invoicer.name, 'Studio & C.');
  assert.equal(pdf.invoicer.vat, before.partitaIva);
  assert.equal(pdf.installments[0].payment?.iban, before.iban);
  const senzaCf = { ...saved, cedente: { ...cedente, emittente: { ...cedente.emittente, codiceFiscale: undefined } } };
  assert.throws(() => buildFatturaXMLData(senzaCf, cliente, legacyAfter), /conservati sulla fattura/);
});

test('personal XML omits blank contacts and rejects incomplete or invalid customer seats with no effect on courtesy', () => {
  const xml = generateFatturaXML(buildFatturaXMLData(conRighe, cliente, config));
  assert.match(xml, /<Nome>Mario<\/Nome>\s*<Cognome>Rossi<\/Cognome>/);
  assert.doesNotMatch(xml, /<Contatti>/);
  for (const c of [undefined, { ...cliente, indirizzo: '', cap: '12ABC', comune: '', nazione: '' }, { ...cliente, indirizzo: 'a'.repeat(61) }]) {
    assert.throws(() => buildFatturaXMLData(conRighe, c, config), SedeClienteNonValidaError);
    assert.equal(buildCourtesyInvoice(conRighe, c, config).installments[0].totalAmount, 1000);
  }
  assert.throws(() => generateFatturaXML({ ...buildFatturaXMLData(conRighe, cliente, config), cliente: { denominazione: 'Cliente', nazione: 'IT' } }), /CAP mancante/);
});

test('native snapshots freeze UK and IBAN PDF coordinates, but the XML has its own beneficiary', () => {
  const pdfDetails = { bic: 'BUKBGB22', sortCode: '20-20-15', numeroConto: '55555555', intestatarioConto: 'Intestatario cortesia' };
  for (const iban of [undefined, 'GB33BUKB20201555555555']) {
    const before = { ...config, ...pdfDetails, iban, courtesyInvoice: { ...config.courtesyInvoice!, bankName: 'Banca storica' } };
    const f = { ...conRighe, cedente: cedenteDaProfilo(before) };
    const payment = buildCourtesyInvoice(f, cliente, config).installments[0].payment;
    assert.deepEqual([payment?.iban, payment?.bic, payment?.sortCode, payment?.accountNumber, payment?.accountHolder, payment?.bank], [iban, pdfDetails.bic, pdfDetails.sortCode, pdfDetails.numeroConto, pdfDetails.intestatarioConto, 'Banca storica']);
    const xml = generateFatturaXML(buildFatturaXMLData(f, cliente, config));
    assert.doesNotMatch(xml, /Intestatario cortesia/);
    if (iban) assert.match(xml, /<Beneficiario>Mario Rossi<\/Beneficiario>/);
    else assert.doesNotMatch(xml, /<DatiPagamento>/);
  }
  const azienda = { ...config, ...pdfDetails, emittente: { ...config.emittente!, denominazione: 'Studio & C.', nome: '', cognome: '' } };
  const f = { ...conRighe, cedente: cedenteDaProfilo(azienda) };
  assert.equal(buildCourtesyInvoice(f, cliente, config).installments[0].payment?.accountHolder, pdfDetails.intestatarioConto);
  assert.doesNotMatch(generateFatturaXML(buildFatturaXMLData(f, cliente, config)), /<Beneficiario>/);
  const legacy = { ...config, iban: undefined, courtesyInvoice: { ...config.courtesyInvoice!, iban: 'GB33BUKB20201555555555' } };
  const fromAlias = { ...conRighe, cedente: cedenteDaProfilo(legacy) };
  assert.equal(buildCourtesyInvoice(fromAlias, cliente, config).installments[0].payment?.iban, legacy.courtesyInvoice.iban);
  assert.doesNotMatch(generateFatturaXML(buildFatturaXMLData(fromAlias, cliente, config)), /<IBAN>/);
});

test('a native snapshot without contacts or bank can complete only from the matching VAT profile for PDF', () => {
  const saved = { ...gbp, cedente: cedenteDaProfilo({ ...config, iban: undefined }) };
  const profilo = { ...config, emittente: { ...config.emittente!, email: 'profilo@example.test' } };
  const completata = buildCourtesyInvoice(saved, cliente, profilo);
  assert.equal(completata.invoicer.contacts?.email, profilo.emittente.email);
  assert.equal(completata.installments[0].payment?.iban, config.iban);
  assert.equal(completata.installments[0].payment?.currency, undefined);
  const diversa = buildCourtesyInvoice(saved, cliente, { ...profilo, partitaIva: '11122233344' });
  assert.equal(diversa.invoicer.contacts?.email, undefined);
  assert.equal(diversa.installments[0].payment, undefined);
  assert.equal(saved.cedente.emittente.email, undefined);
  assert.doesNotMatch(generateFatturaXML(buildFatturaXMLData(saved, cliente, profilo)), /<IBAN>|<Contatti>/);
});

test('a native UK account is not combined with an old courtesy IBAN', () => {
  const before = { ...config, iban: undefined, sortCode: '20-20-15', numeroConto: '55555555', courtesyInvoice: { ...config.courtesyInvoice!, iban: 'IT60X0542811101000000123456', bankName: 'Banca del vecchio IBAN' } };
  const f = { ...conRighe, cedente: cedenteDaProfilo(before) };
  const payment = buildCourtesyInvoice(f, cliente, config).installments[0].payment;
  assert.deepEqual([payment?.iban, payment?.sortCode, payment?.accountNumber, payment?.bank], [undefined, '20-20-15', '55555555', undefined]);
});

test('a canonical account holder is not paired with an unconfirmed legacy IBAN in a courtesy snapshot', () => {
  const profilo = { ...config, iban: undefined, intestatarioConto: 'Altro intestatario', courtesyInvoice: { ...config.courtesyInvoice!, iban: 'IT60X0542811101000000123456', bankName: 'Banca legacy' } };
  const fattura = { ...conRighe, cedente: cedenteDaProfilo(profilo) };
  const payment = buildCourtesyInvoice(fattura, cliente, config).installments[0].payment;
  assert.deepEqual([payment?.iban, payment?.accountHolder, payment?.bank], [undefined, 'Altro intestatario', undefined]);
});
