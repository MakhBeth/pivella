import test from 'node:test';
import assert from 'node:assert/strict';
import { cedenteDaProfilo, denominazioneLegacy, recapitiEmittente } from './cedente';
import { validaCampiCedenteBackup } from './cedentePersistenza';
import { DEFAULT_CONFIG } from './constants/fiscali';
import { buildCourtesyInvoice } from './fatturaDocumento';
import { canonicalJson, createEmptySnapshot, parseSyncFile } from './sync/schema';
import { autoPopulateConfig } from './utils/configAutoPopulate';
import type { Config, Fattura } from '../types';

const stamp = { now: '2026-11-30T10:00:00.000Z', writer: { kind: 'app' as const, id: 'test' } };
const legacy: Config = { ...DEFAULT_CONFIG, id: 'config_u1', userId: 'u1', nomeAttivita: 'Studio precedente', courtesyInvoice: { ...DEFAULT_CONFIG.courtesyInvoice!, vatNumber: '12345678901', companyName: 'Alias cortesia', phone: '+390612345', email: 'legacy@example.test' } };
const fattura: Fattura = { id: 'f1', userId: 'u1', clienteId: 'c1', clienteNome: 'Cliente', data: '2026-09-05', importo: 20 };

test('legacy aliases survive backup and sync but commercial name and courtesy VAT never become fiscal input', () => {
  const backup = JSON.parse(JSON.stringify({ config: [legacy], fatture: [fattura] }));
  assert.equal(validaCampiCedenteBackup(backup), undefined);
  const snap = parseSyncFile(JSON.stringify(backup), stamp).snapshot;
  const config = snap.config[0];
  assert.equal(config.nomeAttivita, 'Studio precedente');
  assert.equal(denominazioneLegacy(config), 'Alias cortesia');
  const pdf = buildCourtesyInvoice(snap.fatture[0], undefined, config);
  assert.equal(pdf.invoicer.name, 'Alias cortesia');
  assert.equal(pdf.invoicer.vat, '12345678901');
  assert.equal(cedenteDaProfilo(config).emittente.denominazione, undefined);
  assert.equal(cedenteDaProfilo(config).partitaIva, '');
  assert.deepEqual(recapitiEmittente(config), { telefono: '+390612345', email: 'legacy@example.test' });
  assert.equal(snap.fatture[0].cedente, undefined);
});

test('explicit deletions survive a manual backup and a sync round trip and block old aliases and imports', () => {
  const deleted: Config = { ...legacy, partitaIva: '01234567890', emittente: { denominazione: '', telefono: '', email: '', codiceFiscale: '01234567890', nome: '', cognome: '', indirizzo: '', numeroCivico: '', cap: '', comune: '', provincia: '', nazione: 'IT' } };
  const backup = JSON.parse(JSON.stringify({ config: [deleted], fatture: [fattura] }));
  assert.equal(validaCampiCedenteBackup(backup), undefined);
  const v1 = parseSyncFile(JSON.stringify(backup), stamp).snapshot;
  const { config: [config] } = parseSyncFile(canonicalJson(v1), stamp).snapshot;
  assert.deepEqual(recapitiEmittente(config), { telefono: '', email: '' });
  assert.equal(denominazioneLegacy(config), undefined);
  assert.equal(buildCourtesyInvoice(fattura, undefined, config).invoicer.name, undefined);
  assert.equal(autoPopulateConfig([{ source: 'xml', partitaIva: config.partitaIva, partitaIvaPaese: 'IT', emittente: { denominazione: 'Studio XML', telefono: '+390600000', email: 'xml@example.test' } }], config), null);
});

test('manual backup and sync reject malformed new fields and allow historical records', () => {
  const snapshot = createEmptySnapshot(stamp);
  const cedente = { source: 'xml', emittente: {}, partitaIvaPaese: 'IT', pagamenti: [{ iban: 'IT00DOC', method: 'MP05', condizioni: 'TP03', coordinateNonVerificabili: true }] } as const;
  for (const backup of [
    { ...snapshot, fatture: [{ ...fattura, riepilogoMonetarioXml: { divisa: 'EUR', totale: '100' } }] },
    { ...snapshot, fatture: [{ ...fattura, riepilogoMonetarioXml: { divisa: '', totale: 100 } }] },
    { ...snapshot, fatture: [{ ...fattura, riepilogoMonetarioXml: { divisa: 'EUR', imponibile: 100 } }] },
    { ...snapshot, fatture: [{ ...fattura, cedente: { ...cedente, pagamenti: [{ condizioni: 'TP04' }] } }] },
    { ...snapshot, fatture: [{ ...fattura, cedente: { ...cedente, pagamenti: [{ dueDate: '0000-01-01' }] } }] },
    { ...snapshot, fatture: [{ ...fattura, cedente: { ...cedente, pagamenti: [{ coordinateNonVerificabili: 'true' }] } }] },
    { ...snapshot, fatture: [{ ...fattura, cedente: { ...cedente, source: 'other' } }] },
    { ...snapshot, fatture: [{ ...fattura, cedente: { ...cedente, pagamenti: [{ iban: 123 }] } }] },
    { ...snapshot, fatture: [{ ...fattura, cedente: { ...cedente, pagamenti: [{ amount: 30 }] } }] },
    { ...snapshot, fatture: [{ ...fattura, cedente: { ...cedente, pagamenti: [{ amount: '30', currency: 'EUR' }] } }] },
    { ...snapshot, config: [{ ...legacy, emittente: { email: false } }] },
  ]) {
    assert.ok(validaCampiCedenteBackup(backup));
    assert.throws(() => parseSyncFile(JSON.stringify(backup), stamp), /non valid/);
  }
  const riepilogoMonetarioXml = { divisa: 'EUR', imponibile: 100, imposta: 22, totale: 122.01, arrotondamento: 0.01 };
  const backup = { ...snapshot, config: [legacy], fatture: [fattura, { ...fattura, id: 'f2', cedente, riepilogoMonetarioXml }] };
  assert.equal(validaCampiCedenteBackup(backup), undefined);
  const [, archived] = parseSyncFile(canonicalJson(backup), stamp).snapshot.fatture;
  assert.deepEqual(archived.cedente, cedente);
  assert.deepEqual(archived.riepilogoMonetarioXml, riepilogoMonetarioXml);
});
