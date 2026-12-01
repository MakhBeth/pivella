import test from 'node:test';
import assert from 'node:assert/strict';
import type { CedenteSnapshot, Config } from '../../types';
import { DEFAULT_CONFIG } from '../constants/fiscali';
import { autoPopulateConfig } from './configAutoPopulate';

const cedente: CedenteSnapshot = {
  source: 'xml', partitaIva: '01234567890', partitaIvaPaese: 'IT',
  emittente: { denominazione: 'Studio', codiceFiscale: '12345678901', indirizzo: 'Via Roma', cap: '00100', comune: 'Roma', nazione: 'FR', telefono: '+390612345', email: 'studio@example.test' },
  pagamenti: [{ iban: 'GB33BUKB20201555555555', method: 'MP05' }],
};

test('autoPopulateConfig fills VAT country independently from office and fills only unset fields', () => {
  const config: Config = { ...DEFAULT_CONFIG, iban: 'IBAN ESISTENTE', emittente: { codiceFiscale: '12345678901', nome: 'Mario', cognome: '', indirizzo: 'Via del profilo', numeroCivico: '', cap: '', comune: '', provincia: '', nazione: '' } };
  const updates = autoPopulateConfig([cedente], config);
  assert.equal(updates?.partitaIva, cedente.partitaIva);
  assert.equal(updates?.partitaIvaPaese, 'IT');
  assert.equal(updates?.iban, undefined);
  assert.deepEqual(updates?.emittente, { ...config.emittente, cap: '00100', comune: 'Roma', nazione: 'FR', denominazione: 'Studio', telefono: '+390612345', email: 'studio@example.test' });
  assert.equal(config.emittente?.denominazione, undefined);
  const conflitto = { ...config, emittente: { ...config.emittente!, codiceFiscale: '22345678901' } };
  assert.equal(autoPopulateConfig([cedente], conflitto), null);
});

test('autoPopulateConfig leaves disputed fields and an explicitly cleared field untouched', () => {
  const config = { ...DEFAULT_CONFIG, partitaIva: cedente.partitaIva, emittente: { ...cedente.emittente, denominazione: '', telefono: '', email: undefined, indirizzo: '', cap: '' } as Config['emittente'] };
  const altro = { ...cedente, emittente: { ...cedente.emittente, indirizzo: 'Via Milano', email: 'milan@example.test' }, pagamenti: [{ iban: 'IT60X0542811101000000123456', method: 'MP05' }] };
  for (const turno of [[cedente, altro], [altro, cedente]]) {
    const updates = autoPopulateConfig(turno, config);
    assert.deepEqual(updates, { emittente: { ...config.emittente, cap: '00100' } });
  }
  const compat = { ...DEFAULT_CONFIG, courtesyInvoice: { ...DEFAULT_CONFIG.courtesyInvoice!, phone: '+390611111', email: '' } };
  const updates = autoPopulateConfig([cedente], compat);
  assert.equal(updates?.emittente?.telefono, undefined);
  assert.equal(updates?.emittente?.email, cedente.emittente.email);
  assert.equal(updates?.iban, cedente.pagamenti?.[0].iban);
});

test('autoPopulateConfig never adds an IBAN to an identified or unassociable profile account', () => {
  const config = { ...DEFAULT_CONFIG, partitaIva: cedente.partitaIva };
  for (const conto of [
    { bic: 'BARCGB22', sortCode: '20-10-10', numeroConto: '12345678' },
    { bic: 'BARCGB22' },
    { intestatarioConto: 'Beneficiario non verificabile' },
    { courtesyInvoice: { ...config.courtesyInvoice!, iban: 'IT60X0542811101000000123456' } },
  ]) assert.equal(autoPopulateConfig([cedente], { ...config, ...conto })?.iban, undefined);
  assert.equal(autoPopulateConfig([cedente], config)?.iban, cedente.pagamenti?.[0].iban);
  const invalid = { ...cedente, pagamenti: [{ method: 'MP05', iban: 'GB34BUKB20201555555555' }] };
  assert.equal(autoPopulateConfig([invalid], config)?.iban, undefined);
});

test('autoPopulateConfig promotes the sole IBAN alias only when compatible documents confirm it without conflicting coordinates', () => {
  const iban = cedente.pagamenti![0].iban!;
  const config = { ...DEFAULT_CONFIG, partitaIva: cedente.partitaIva, courtesyInvoice: { ...DEFAULT_CONFIG.courtesyInvoice!, iban } };
  assert.equal(autoPopulateConfig([cedente], config)?.iban, iban);
  for (const occupato of [{ bic: 'BUKBGB22' }, { sortCode: '20-10-10' }, { numeroConto: '12345678' }, { intestatarioConto: 'Studio' }, { courtesyInvoice: { ...config.courtesyInvoice, bankName: 'Banca' } }]) {
    assert.equal(autoPopulateConfig([cedente], { ...config, ...occupato })?.iban, undefined);
  }
  const altroConto = { ...cedente, pagamenti: [{ method: 'MP05', iban: 'IT60X0542811101000000123456' }] };
  for (const esiti of [[altroConto], [cedente, altroConto], [altroConto, cedente]]) {
    assert.equal(autoPopulateConfig(esiti, config)?.iban, undefined);
  }
});
