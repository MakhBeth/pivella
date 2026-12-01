import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DOMParser } from '@xmldom/xmldom';
import { DEFAULT_CONFIG } from '../../lib/constants/fiscali';
import { cedenteDaProfilo } from '../../lib/cedente';
import { datiCedenteXML } from '../../lib/fatturaDocumento';
import { generateFatturaXML, problemiCedenteXML } from '../../lib/xml/generator';
import { RiepilogoCedente } from './NuovaFatturaModal';

function parse(text: string) {
  return new DOMParser().parseFromString(text, 'text/xml');
}

test('RiepilogoCedente is read-only and shows the cedente used by Genera XML with a native settings link', () => {
  for (const denominazione of [undefined, 'Studio & C.']) {
    const dati = datiCedenteXML(cedenteDaProfilo({
      ...DEFAULT_CONFIG, partitaIva: '01234567890',
      emittente: { codiceFiscale: 'RSSMRA80A01H501U', denominazione, nome: 'Mario', cognome: 'Rossi', indirizzo: 'Via Roma', numeroCivico: '', cap: '00100', comune: 'Roma', provincia: '', nazione: 'IT', telefono: '+390612345', email: 'cedente@example.test' },
    }));
    const summary = parse(renderToStaticMarkup(createElement(RiepilogoCedente, { dati, errore: '', onClose: () => {} })));
    assert.equal(summary.getElementsByTagName('input').length, 0);
    assert.deepEqual(Array.from(summary.getElementsByTagName('dt'), dt => dt.textContent), [
      denominazione ? 'Denominazione' : 'Nome e cognome', 'Partita IVA', 'Codice fiscale', 'Sede', 'Telefono', 'Email',
    ]);
    const link = summary.getElementsByTagName('a')[0];
    assert.equal(link.getAttribute('href'), '#/impostazioni?sezione=emittente');
    assert.equal(link.textContent, 'Modifica nelle Impostazioni');
    const xml = generateFatturaXML({ ...dati, cliente: { denominazione: 'Cliente', indirizzo: 'Via Milano', cap: '20100', comune: 'Milano', nazione: 'IT' }, numero: '01', data: '2026-11-30', righe: [{ descrizione: 'Servizio', quantita: 1, prezzoUnitario: 10 }] });
    const issuer = parse(xml).getElementsByTagName('CedentePrestatore')[0];
    const value = (tag: string) => issuer.getElementsByTagName(tag)[0]?.textContent;
    assert.deepEqual(Array.from(summary.getElementsByTagName('dd'), dd => dd.textContent), [
      value('Denominazione') || `${value('Nome')} ${value('Cognome')}`,
      `${value('IdPaese')} ${value('IdCodice')}`,
      value('CodiceFiscale'),
      [value('Indirizzo'), value('CAP'), value('Comune'), value('Nazione')].join(' '),
      value('Telefono'), value('Email'),
    ]);
  }
});

test('RiepilogoCedente exposes which required fields block export in a live region', () => {
  const dati = datiCedenteXML(cedenteDaProfilo(DEFAULT_CONFIG));
  const errore = problemiCedenteXML(dati).map(p => p.messaggio).join('; ');
  const p = parse(renderToStaticMarkup(createElement(RiepilogoCedente, { dati, errore, onClose: () => {} }))).getElementsByTagName('p')[0];
  assert.equal(p.getAttribute('id'), 'nuova-fattura-errori-cedente');
  assert.equal(p.getAttribute('aria-live'), 'polite');
  assert.match(p.textContent ?? '', /Partita IVA mancante.*CAP mancante/);
});
