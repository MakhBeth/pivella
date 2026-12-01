import test from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory } from 'fake-indexeddb';
import { IndexedDBManager } from '../db/IndexedDBManager';
import { DOMParser } from '@xmldom/xmldom';
import { strToU8, zipSync } from 'fflate';
import { buildCourtesyInvoice, buildFatturaXMLData } from '../fatturaDocumento';
import { formatDate } from './dateHelpers';
import { parseXmlToInvoice } from '../pdf/xmlParser';
import { DEFAULT_CONFIG } from '../constants/fiscali';
import { autoPopulateConfig } from './configAutoPopulate';
import { extractXmlFromZip } from './xmlParsing';

import type { Fattura } from '../../types';
import { generateFatturaXML, type FatturaXMLData } from '../xml/generator';
import { createEmptySnapshot, parseSyncFile } from '../sync/schema';
import { getDuplicateKey, processBatchXmlFiles, salvaImportXml } from './batchImport';

const parseDocument = (xml: string) => new DOMParser().parseFromString(xml, 'text/xml') as unknown as Document;
// Parser minimo al posto di parseFatturaXML (che usa querySelector del browser)
const parseFatturaXML = (xml: string) => {
  const doc = parseDocument(xml);
  const t = (tag: string) => doc.getElementsByTagName(tag)[0]?.textContent ?? '';
  return { importo: Number(t('ImportoTotaleDocumento')), data: t('Data'), dataIncasso: t('Data'), numero: t('Numero'), clienteNome: t('Denominazione'), clientePiva: t('IdCodice') };
};
const base: FatturaXMLData = {
  emittente: { codiceFiscale: 'RSSMRA80A01H501U', nome: 'Mario', cognome: 'Rossi', indirizzo: 'Via', numeroCivico: '1', cap: '00100', comune: 'Roma', provincia: 'RM', nazione: 'IT' },
  partitaIva: '01234567890', partitaIvaPaese: 'IT', cliente: { denominazione: 'Acme', partitaIva: '09876543210', nazione: 'IT', indirizzo: 'Via Milano', cap: '20100', comune: 'Milano' }, numero: '07', data: '2026-03-10',
  righe: [{ descrizione: 'Sviluppo', quantita: 2, prezzoUnitario: 500 }],
};
const run = (xml: string, existing: Fattura[] = []) =>
  processBatchXmlFiles([{ name: 'a.xml', content: xml }], existing, [{ id: 'c1', userId: 'u1', nome: 'Acme', piva: '09876543210' }], parseFatturaXML, null, parseDocument, [{ codice: 'EUR', simbolo: '€' }, { codice: 'GBP', simbolo: '£' }]);
const saved = (over: Partial<Fattura>): Fattura => ({ id: 'f1', userId: 'u1', numero: '07', data: '2026-03-10', clienteId: 'c1', clienteNome: 'Acme', importo: 1000, ...over });

test('getDuplicateKey recomputes regardless of the stored format', () => {
  const k = getDuplicateKey(saved({}));
  assert.equal(getDuplicateKey(saved({ duplicateKey: '07-2026-03-10-1000' })), k);
  assert.equal(getDuplicateKey(saved({ duplicateKey: '07|2026-03-10|1000.00' })), k);
});

test('a new invoice is imported with its righe', async () => {
  const { newFatture, summary } = await run(generateFatturaXML(base));
  assert.equal(summary.imported, 1);
  assert.deepEqual(newFatture[0].righe, base.righe);
  assert.equal(newFatture[0].righeSource, 'xml');
  assert.equal(newFatture[0].cedente?.source, 'xml');
  assert.equal(newFatture[0].cedente?.emittente.nome, 'Mario');
});

test('a duplicate without righe is enriched, whatever its stored key format', async () => {
  for (const duplicateKey of ['07-2026-03-10-1000', '07|2026-03-10|1000.00', undefined]) {
    const { newFatture, enrichedFatture, summary } = await run(generateFatturaXML(base), [saved({ duplicateKey })]);
    assert.equal(newFatture.length, 0);
    assert.equal(summary.enriched, 1);
    assert.equal(summary.duplicates, 0);
    assert.deepEqual(enrichedFatture[0].righe, base.righe);
    assert.equal(enrichedFatture[0].id, 'f1');
    assert.equal(enrichedFatture[0].cedente, undefined);
    assert.equal(enrichedFatture[0].riepilogoMonetarioXml, undefined);
  }
});

test('a duplicate that already has righe is left alone', async () => {
  const { enrichedFatture, summary } = await run(generateFatturaXML(base), [saved({ righe: [{ descrizione: 'Mia', quantita: 1, prezzoUnitario: 1000 }] })]);
  assert.equal(enrichedFatture.length, 0);
  assert.equal(summary.duplicates, 1);
});

test('a non-representable invoice is imported without righe and reported', async () => {
  const xml = generateFatturaXML({ ...base, righe: [{ descrizione: 'X', quantita: 1, prezzoUnitario: 100 }] }).replace(/<ImportoTotaleDocumento>100\.00</, '<ImportoTotaleDocumento>102.00<');
  const { newFatture, summary } = await run(xml);
  assert.equal(newFatture[0].righe, undefined);
  assert.equal(summary.righeNonImportate.length, 1);
  assert.match(summary.righeNonImportate[0].motivo, /totale documento/);
});

test('a foreign invoice saves currency metadata; enrichment checks currency and rate', async () => {
  const gbp: FatturaXMLData = { ...base, righe: [{ descrizione: 'W', quantita: 1, prezzoUnitario: 1000 }], valuta: 'GBP', tassoCambio: 0.84, dataCambio: '2026-03-09' };
  const xml = generateFatturaXML(gbp);
  const { newFatture } = await run(xml);
  assert.equal(newFatture[0].valuta, 'GBP');
  assert.equal(newFatture[0].valutaSimbolo, '£');
  assert.equal(newFatture[0].importoValuta, 1000);
  assert.equal(newFatture[0].tassoCambio, 0.84);
  assert.equal(newFatture[0].dataCambio, '2026-03-09');
  assert.deepEqual(newFatture[0].righe, gbp.righe);

  const esistente = saved({ importo: 1190.48, valuta: 'GBP', tassoCambio: 0.84 });
  assert.equal((await run(xml, [esistente])).summary.enriched, 1);
  const cambioDiverso = await run(xml, [saved({ importo: 1190.48, valuta: 'GBP', tassoCambio: 0.9 })]);
  assert.equal(cambioDiverso.summary.enriched, 0);
  assert.equal(cambioDiverso.summary.righeNonImportate.length, 1);
  const valutaDiversa = await run(xml, [saved({ importo: 1190.48 })]);
  assert.equal(valutaDiversa.summary.enriched, 0);
});

test('an invalid RiferimentoData is dropped, and the imported fattura still passes the sync validator', async () => {
  const gbp: FatturaXMLData = { ...base, righe: [{ descrizione: 'W', quantita: 1, prezzoUnitario: 1000 }], valuta: 'GBP', tassoCambio: 0.84, dataCambio: '2026-03-09' };
  const xml = generateFatturaXML(gbp).replace('<RiferimentoData>2026-03-09</RiferimentoData>', '<RiferimentoData>non-una-data</RiferimentoData>');
  const { newFatture, summary } = await run(xml);
  assert.equal(summary.imported, 1);
  assert.equal(newFatture[0].dataCambio, undefined);

  const stamp = { now: '2026-01-01T00:00:00.000Z', writer: { id: 'app-1', kind: 'app' as const } };
  const snapshot = createEmptySnapshot(stamp);
  snapshot.fatture.push({ ...newFatture[0], userId: 'u1' } as Fattura);
  const { snapshot: parsed } = parseSyncFile(JSON.stringify(snapshot), stamp);
  assert.equal(parsed.fatture[0].dataCambio, undefined);
});


test('a structurally valid invoice with unrepresentable lines still keeps its document cedente and payment', async () => {
  const emittente = { ...base.emittente, denominazione: 'Studio & C.', nome: '', cognome: '', telefono: '+390612345', email: 'studio@example.test', nazione: 'FR' };
  const xml = generateFatturaXML({ ...base, emittente, iban: 'GB33BUKB20201555555555', bic: 'BUKBGB22', beneficiario: 'Intestatario documento' })
    .replace('<AliquotaIVA>0.00</AliquotaIVA>', '<AliquotaIVA>22.00</AliquotaIVA>');
  const result = await run(xml);
  const f = result.newFatture[0];
  assert.equal(result.summary.imported, 1);
  assert.equal(f.righe, undefined);
  assert.equal(f.cedente?.emittente.denominazione, 'Studio & C.');
  assert.equal(f.cedente?.emittente.telefono, emittente.telefono);
  assert.equal(f.cedente?.emittente.email, emittente.email);
  assert.equal(f.cedente?.emittente.nazione, 'FR');
  assert.equal(f.cedente?.partitaIvaPaese, 'IT');
  assert.equal(f.cedente?.emittente.codiceFiscale, emittente.codiceFiscale);
  assert.equal(f.cedente?.pagamenti?.[0].bic, 'BUKBGB22');
  assert.equal(f.cedente?.pagamenti?.[0].accountHolder, 'Intestatario documento');
  assert.equal(result.cedentiValidi.length, 1);
});

test('XML batches and ZIPs only propose valid matching issuers, independent of file order', async () => {
  const ditta = { ...base.emittente, nome: '', cognome: '', denominazione: 'Studio Documento', telefono: '+390612345', email: 'documento@example.test' };
  const compatibile = generateFatturaXML({ ...base, emittente: ditta });
  const diverso = generateFatturaXML({ ...base, numero: '08', emittente: { ...ditta, denominazione: 'Altro' }, partitaIvaPaese: 'FR' });
  const nonvalido = compatibile.replace('<Numero>07</Numero>', '<Numero>09</Numero>').replace('<CAP>20100</CAP>', '<CAP>ERR</CAP>');
  const nonfattura = '<root>' + compatibile.replace(/^<\?xml[^?]*\?>/, '') + '</root>';
  const xmls = [{ name: 'primo.xml', content: diverso }, { name: 'ok.xml', content: compatibile }, { name: 'sede-errata.xml', content: nonvalido }, { name: 'malformato.xml', content: '<FatturaElettronica' }, { name: 'contenitore.xml', content: nonfattura }];
  const zipped = new File([Buffer.from(zipSync(Object.fromEntries(xmls.map(file => [file.name, strToU8(file.content)]))))], 'lotto.zip');
  for (const files of [xmls, [...xmls].reverse(), await extractXmlFromZip(zipped)]) {
    const result = await processBatchXmlFiles(files, [], [], parseFatturaXML, null, parseDocument);
    assert.equal(result.cedentiValidi.length, 2);
    assert.equal(autoPopulateConfig(result.cedentiValidi, DEFAULT_CONFIG), null);
    const updates = autoPopulateConfig(result.cedentiValidi, { ...DEFAULT_CONFIG, partitaIva: base.partitaIva });
    assert.equal(updates?.emittente?.denominazione, ditta.denominazione);
    assert.equal(updates?.emittente?.email, ditta.email);
  }
  assert.equal(autoPopulateConfig((await run(diverso)).cedentiValidi, { ...DEFAULT_CONFIG, partitaIva: base.partitaIva }), null);
});

test('a profile with no VAT cannot use a matching tax code instead of IdFiscaleIVA', async () => {
  const xml = generateFatturaXML({ ...base, partitaIva: base.emittente.codiceFiscale! }).replace(/<IdFiscaleIVA>[\s\S]*?<\/IdFiscaleIVA>/, '');
  const { cedentiValidi, newFatture } = await run(xml);
  assert.equal(newFatture[0].cedente?.partitaIva, undefined);
  assert.equal(newFatture[0].cedente?.emittente.codiceFiscale, base.emittente.codiceFiscale);
  assert.deepEqual(cedentiValidi, []);
  assert.equal(autoPopulateConfig(cedentiValidi, DEFAULT_CONFIG), null);
});

test('a new XML without CedentePrestatore cannot borrow the active profile; a historical duplicate stays historical', async () => {
  const xml = generateFatturaXML(base).replace(/<CedentePrestatore>[\s\S]*?<\/CedentePrestatore>/, '');
  const result = await run(xml);
  const imported = { ...result.newFatture[0], userId: 'u1' };
  assert.equal(result.summary.imported, 1);
  assert.equal(imported.cedente?.source, 'xml');
  assert.equal(imported.cedente?.partitaIva, undefined);
  assert.deepEqual(result.cedentiValidi, []);
  const profile = { ...DEFAULT_CONFIG, emittente: base.emittente as NonNullable<typeof DEFAULT_CONFIG.emittente>, partitaIva: base.partitaIva };
  assert.throws(() => buildFatturaXMLData(imported, undefined, profile), /cedente conservati sulla fattura/);
  assert.equal(buildCourtesyInvoice(imported, undefined, profile).invoicer.name, '');
  assert.equal(buildCourtesyInvoice(saved({}), undefined, profile).invoicer.name, 'Mario Rossi');
  const historical = await run(xml, [saved({})]);
  assert.equal(historical.summary.enriched, 1);
  assert.equal(historical.enrichedFatture[0].cedente, undefined);
});

test('an empty DettaglioLinee does not make the issuer a profile candidate', async () => {
  const xml = generateFatturaXML(base).replace(/<DettaglioLinee>[\s\S]*?<\/DettaglioLinee>/, '<DettaglioLinee/>');
  const { summary, cedentiValidi } = await run(xml);
  assert.equal(summary.imported, 1);
  assert.deepEqual(cedentiValidi, []);
  assert.equal(autoPopulateConfig(cedentiValidi, DEFAULT_CONFIG), null);
});

test('an invalid IBAN (including a failed MOD97 check) disqualifies only profile autocompletion', async () => {
  for (const iban of ['ERR', 'GB34BUKB20201555555555']) {
    const { newFatture, cedentiValidi } = await run(generateFatturaXML({ ...base, iban }));
    assert.equal(newFatture[0].cedente?.pagamenti?.[0].iban, iban);
    assert.deepEqual(cedentiValidi, []);
    assert.equal(autoPopulateConfig(cedentiValidi, DEFAULT_CONFIG), null);
  }
});

test('sane signed lines and omitted quantity remain candidates but invalid quantities, VAT and summaries do not', async () => {
  const xml = generateFatturaXML({ ...base, righe: [{ descrizione: 'Nota', quantita: 1, prezzoUnitario: -100 }] }).replace(/<Quantita>[^<]*<\/Quantita>/, '');
  const { cedentiValidi } = await run(xml);
  assert.equal(cedentiValidi.length, 1);
  for (const changed of [
    xml.replace('<PrezzoUnitario>', '<Quantita>NaN</Quantita><PrezzoUnitario>'),
    xml.replace('<AliquotaIVA>0.00</AliquotaIVA>', '<AliquotaIVA>100.01</AliquotaIVA>'),
    xml.replace('<DatiRiepilogo>', '<DatiRiepilogo><Imposta>42.00</Imposta>'),
    xml.replace(/<Descrizione>[^<]*<\/Descrizione>/, '<Descrizione><Altra>Nota</Altra></Descrizione>'),
    xml.replace(/<Imposta>[^<]*<\/Imposta>/, '<Imposta></Imposta>'),
  ]) assert.deepEqual((await run(changed)).cedentiValidi, []);
});

test('only Header then one or more Bodies then an optional XMLDSIG Signature can complete the profile', async () => {
  const xml = generateFatturaXML(base);
  const header = xml.match(/<FatturaElettronicaHeader>[\s\S]*?<\/FatturaElettronicaHeader>/)![0];
  const body = xml.match(/<FatturaElettronicaBody>[\s\S]*?<\/FatturaElettronicaBody>/)![0];
  const firma = '<ds:Signature xmlns:ds="http://www.w3.org/2000/09/xmldsig#"/>';
  const struttura = (root: string) => xml.replace(header, '').replace(body, root);
  for (const root of [header + body, header + body + body, header + body + firma]) {
    assert.equal((await run(struttura(root))).cedentiValidi.length, 1);
  }
  for (const root of [body + header, header + firma + body, header + body + firma + firma, header + body + '<Signature/>', header + body + '<Inatteso/>', header + body + 'Testo', header.replace('</FatturaElettronicaHeader>', '<Numero>07</Numero><Data>2026-03-10</Data><ImportoTotaleDocumento>1000.00</ImportoTotaleDocumento></FatturaElettronicaHeader>')]) {
    const result = await run(struttura(root));
    assert.equal(result.summary.imported, 1);
    assert.deepEqual(result.cedentiValidi, []);
    assert.equal(autoPopulateConfig(result.cedentiValidi, DEFAULT_CONFIG), null);
  }
  const duplicate = await run(struttura(body + header), [saved({ righe: base.righe })]);
  assert.equal(duplicate.summary.duplicates, 1);
});

test('imported regime survives sync but unsupported XML reconstruction is rejected, not relabelled RF19', async () => {
  const input = generateFatturaXML(base).replace('<RegimeFiscale>RF19</RegimeFiscale>', '<RegimeFiscale>RF01</RegimeFiscale>');
  const { newFatture, cedentiValidi } = await run(input);
  assert.equal(cedentiValidi[0].regimeFiscale, 'RF01');
  const stamp = { now: '2026-03-10T00:00:00.000Z', writer: { id: 'test', kind: 'app' as const } };
  const snapshot = createEmptySnapshot(stamp);
  snapshot.fatture.push({ ...newFatture[0], userId: 'u1' });
  const [archived] = parseSyncFile(JSON.stringify(snapshot), stamp).snapshot.fatture;
  assert.equal(archived.cedente?.regimeFiscale, 'RF01');
  const cliente = { ...base.cliente, id: 'c1', userId: 'u1', nome: 'Acme', piva: base.cliente.partitaIva };
  assert.throws(() => buildFatturaXMLData(archived, cliente, DEFAULT_CONFIG), /regime fiscale RF01.*non è supportato/);
  assert.equal(buildCourtesyInvoice(archived, cliente, DEFAULT_CONFIG).invoicer.name, 'Mario Rossi');
});

test('single imported payment keeps its calendar deadline, without inventing XML dates when absent', async () => {
  const xml = generateFatturaXML({ ...base, iban: 'GB33BUKB20201555555555', importoPagamentoEUR: 30 });
  const cliente = { ...base.cliente, id: 'c1', userId: 'u1', nome: 'Acme', piva: base.cliente.partitaIva };
  for (const [raw, normalized] of [['2026-11-30Z', '2026-11-30'], ['2026-11-30+14:00', '2026-11-30'], ['2026-11-30-08:00', '2026-11-30'], ['2026-11-30+14:01', undefined], ['2026-11-31', undefined], ['0000-01-01', undefined], [undefined, undefined]]) {
    const input = xml.replace(/<DataScadenzaPagamento>[^<]+<\/DataScadenzaPagamento>/, raw ? `<DataScadenzaPagamento>${raw}</DataScadenzaPagamento>` : '');
    const { newFatture, cedentiValidi, summary } = await run(input);
    assert.equal(summary.imported, 1);
    assert.equal(Boolean(autoPopulateConfig(cedentiValidi, DEFAULT_CONFIG)?.iban), Boolean(normalized || !raw));
    const archived = { ...newFatture[0], userId: 'u1' };
    assert.equal(archived.cedente?.pagamenti?.[0].dueDate, normalized);
    const output = generateFatturaXML(buildFatturaXMLData(archived, cliente, DEFAULT_CONFIG));
    assert.match(output, /<ImportoPagamento>30\.00<\/ImportoPagamento>/);
    if (normalized) assert.ok(output.includes(`<DataScadenzaPagamento>${normalized}</DataScadenzaPagamento>`));
    else assert.doesNotMatch(output, /DataScadenzaPagamento/);
    assert.doesNotMatch(output, /DataRiferimentoTerminiPagamento/);
    for (const doc of [parseXmlToInvoice(input, parseDocument), buildCourtesyInvoice(archived, cliente, DEFAULT_CONFIG)]) {
      const date = doc.installments[0].payment?.regularPaymentDate;
      assert.equal(date && formatDate(date), normalized);
      assert.equal(date?.toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric' }), normalized ? '30/11/2026' : undefined);
    }
  }
});

test('impossible payment reference dates are excluded only from settings autofill', async () => {
  const xml = generateFatturaXML({ ...base, iban: 'GB33BUKB20201555555555' });
  for (const [riferimento, valido] of [['2028-02-29-08:00', true], ['2026-02-29', false], ['0000-01-01', false], ['2026-03-10T00:00:00', false]] as const) {
    const input = xml.replace(/<DataRiferimentoTerminiPagamento>[^<]+<\/DataRiferimentoTerminiPagamento>/, `<DataRiferimentoTerminiPagamento>${riferimento}</DataRiferimentoTerminiPagamento>`);
    const result = await run(input);
    assert.equal(result.summary.imported, 1);
    assert.equal(result.cedentiValidi.length, valido ? 1 : 0);
    assert.equal(Boolean(autoPopulateConfig(result.cedentiValidi, DEFAULT_CONFIG)?.iban), valido);
  }
});

test('single imported bank payment retains the documented condition and omits reconstruction when it is unproven', async () => {
  const xml = generateFatturaXML({ ...base, iban: 'GB33BUKB20201555555555', importoPagamentoEUR: 30, beneficiario: 'Intestatario documento' });
  assert.match(xml, /<CondizioniPagamento>TP02<\/CondizioniPagamento>/);
  const cliente = { ...base.cliente, id: 'c1', userId: 'u1', nome: 'Acme', piva: base.cliente.partitaIva };
  for (const condizioni of ['TP01', 'TP02', 'TP03', 'TP00', undefined, 'TP01</CondizioniPagamento><CondizioniPagamento>TP03']) {
    const basePagamento = condizioni === 'TP01' ? xml.replace('<Beneficiario>Intestatario documento</Beneficiario>', '') : xml;
    const input = basePagamento.replace('<CondizioniPagamento>TP02</CondizioniPagamento>', condizioni ? `<CondizioniPagamento>${condizioni}</CondizioniPagamento>` : '');
    const { newFatture, summary } = await run(input);
    assert.equal(summary.imported, 1);
    const fattura = { ...newFatture[0], userId: 'u1' };
    const valid = condizioni === 'TP01' || condizioni === 'TP02' || condizioni === 'TP03';
    assert.equal(fattura.cedente?.pagamenti?.[0].condizioni, valid ? condizioni : undefined);
    const ricostruito = generateFatturaXML(buildFatturaXMLData(fattura, cliente, DEFAULT_CONFIG));
    assert.match(ricostruito, /<ImportoTotaleDocumento>1000\.00<\/ImportoTotaleDocumento>/);
    if (valid) {
      assert.ok(ricostruito.includes(`<CondizioniPagamento>${condizioni}</CondizioniPagamento>`));
      assert.match(ricostruito, /<ImportoPagamento>30\.00<\/ImportoPagamento>/);
      if (condizioni === 'TP01') assert.doesNotMatch(ricostruito, /<Beneficiario>/);
      else assert.match(ricostruito, /<Beneficiario>Intestatario documento<\/Beneficiario>/);
    } else assert.doesNotMatch(ricostruito, /<DatiPagamento>/);
    assert.equal(buildCourtesyInvoice(fattura, cliente, DEFAULT_CONFIG).installments[0].payment?.amount, 30);
  }
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(accept => { resolve = accept; });
  return { promise, resolve };
}

test('salvaImportXml keeps writes bound to the starting profile and never completes an abandoned import', async t => {
  const db = new IndexedDBManager({ factory: new IDBFactory() });
  await db.init();
  t.after(() => db.close());
  for (const switchDuring of ['file', 'db', 'never']) {
    const start = new AbortController();
    let uiCompletions = 0;
    const deferredFile = deferred<string>();
    const pendingDb = deferred<void>();
    const dbStarted = deferred<void>();
    const owner = 'u1';
    const task = deferredFile.promise.then(async xml => salvaImportXml(await run(xml), {
      addCliente: async cliente => { await db.put('clienti', { ...cliente, userId: owner }); },
      addFattura: async fattura => {
        dbStarted.resolve();
        await pendingDb.promise;
        await db.put('fatture', { ...fattura, userId: owner });
      },
      updateFattura: async fattura => { await db.put('fatture', fattura); },
    }, start.signal, () => { uiCompletions++; }));
    if (switchDuring === 'file') start.abort();
    deferredFile.resolve(generateFatturaXML(base));
    await dbStarted.promise;
    if (switchDuring === 'db') start.abort();
    pendingDb.resolve();
    await task;
    assert.equal(uiCompletions, switchDuring === 'never' ? 1 : 0);
  }
  assert.equal((await db.getAllForUser('fatture', 'u1')).length, 3);
  assert.deepEqual(await db.getAllForUser('fatture', 'u2'), []);
  assert.equal((await db.getAllForUser('clienti', 'u1')).length, 3);
  assert.deepEqual(await db.getAllForUser('clienti', 'u2'), []);
});
