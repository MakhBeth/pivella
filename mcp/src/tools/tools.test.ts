import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, sep } from 'node:path';

import { SYNC_FILENAME } from '../../../src/lib/sync/backup';
import { createEmptySnapshot, parseSyncFile, type Proposal } from '../../../src/lib/sync/schema';
import { fromBytes, memoryFileSystem, text, type MemoryFileSystem } from '../../../src/lib/sync/testing/memoryFileSystem';
import { DEFAULT_CONFIG } from '../../../src/lib/constants/fiscali';
import { calcolaFiscale } from '../../../src/lib/utils/calculations';
import { getInpsCalculationInput } from '../../../src/lib/utils/forfettario';
import { risolviDeduzioneInps } from '../../../src/lib/utils/deduzioneInps';
import { FileDataSource } from '../fileDataSource';
import { TOOLS, runTool, type ToolContext, type ToolOutcome } from './index';

const T0 = '2026-09-01T00:00:00.000Z';
const NOW = '2026-09-14T10:00:00.000Z';
const OLD = '2026-08-01T00:00:00.000Z';

function seed() {
  const s = createEmptySnapshot({ now: T0, writer: { id: 'app-1', kind: 'app' } });
  s.users.push({ id: 'u1', nome: 'Davide', createdAt: T0, color: '#123456' }, { id: 'u2', nome: 'Altro', createdAt: T0 });
  s.config.push({
    ...DEFAULT_CONFIG, id: 'config_u1', userId: 'u1', partitaIva: '01234567890', annoApertura: 2020, codiciAteco: ['62.01'],
    valute: [{ codice: 'EUR', simbolo: '€' }, { codice: 'GBP', simbolo: '£' }],
    emittente: { codiceFiscale: 'RSSMRA80A01H501U', nome: 'Mario', cognome: 'Rossi', indirizzo: 'Via', numeroCivico: '1', cap: '00100', comune: 'Roma', provincia: 'RM', nazione: 'IT' },
    courtesyInvoice: { ...DEFAULT_CONFIG.courtesyInvoice!, logoBase64: 'AAAA', logoMimeType: 'image/png' },
  });
  s.clienti.push(
    { id: 'c1', userId: 'u1', nome: 'Acme', indirizzo: 'Via Milano', cap: '20100', comune: 'Milano', nazione: 'IT', rate: 400, billingUnit: 'giornata' },
    { id: 'c2', userId: 'u1', nome: 'Beta' },
    { id: 'c9', userId: 'u2', nome: 'Altrui', indirizzo: 'Via Milano', cap: '20100', comune: 'Milano', nazione: 'IT' },
  );
  s.fatture.push(
    { id: 'f1', userId: 'u1', clienteId: 'c1', clienteNome: 'Acme', numero: '01', data: '2026-01-10', dataIncasso: '2026-01-20', importo: 1000, righe: [{ descrizione: 'Sviluppo', quantita: 2, prezzoUnitario: 500 }] },
    { id: 'f2', userId: 'u1', clienteId: 'c1', clienteNome: 'Acme', numero: '02', data: '2026-03-10', importo: 500, incassato: false },
    { id: 'f3', userId: 'u1', clienteId: 'c2', clienteNome: 'Beta', numero: '03', data: '2026-12-28', dataIncasso: '2027-01-05', importo: 300 },
    { id: 'f4', userId: 'u1', clienteId: 'c2', clienteNome: 'Beta', numero: '05', data: '2025-06-01', dataIncasso: '2025-06-01', importo: 200 },
    { id: 'f9', userId: 'u2', clienteId: 'c9', clienteNome: 'Altrui', data: '2026-02-01', importo: 999 },
  );
  s.workLogs.push(
    { id: 'w1', userId: 'u1', clienteId: 'c1', data: '2026-09-01', tipo: 'giornata', quantita: 1 },
    { id: 'w2', userId: 'u1', clienteId: 'c1', data: '2026-09-02', tipo: 'giornata', quantita: 0.5 },
    { id: 'w3', userId: 'u1', clienteId: 'c2', data: '2026-09-03', tipo: 'ore', ore: '3' },
    { id: 'w4', userId: 'u1', clienteId: '__vacation__', data: '2026-09-04', tipo: 'giornata', quantita: 1 },
    { id: 'w5', userId: 'u1', clienteId: 'c1', data: '2026-08-15', tipo: 'giornata', quantita: 1 },
    { id: 'w9', userId: 'u2', clienteId: 'c9', data: '2026-09-01', tipo: 'giornata', quantita: 1 },
  );
  s.scadenze.push(
    { id: 's1', userId: 'u1', visibleId: 'v1', annoRiferimento: 2025, annoVersamento: 2026, date: '2026-06-30', tipo: 'saldo_irpef', label: 'Saldo IRPEF', importo: 100, interessi: 0, totale: 100, pagato: false },
    { id: 's2', userId: 'u1', visibleId: 'v2', annoRiferimento: 2025, annoVersamento: 2026, date: '2026-06-30', tipo: 'saldo_inps', label: 'Saldo INPS', importo: 50, interessi: 1, totale: 51, pagato: true, dataPagamento: '2026-06-30' },
    { id: 's3', userId: 'u1', visibleId: 'v3', annoRiferimento: 2024, annoVersamento: 2025, date: '2025-06-30', tipo: 'saldo_irpef', label: 'Vecchia', importo: 10, interessi: 0, totale: 10, pagato: false },
  );
  return s;
}

function pending(id: string, userId: string, createdAt: string): Proposal {
  const expiresAt = new Date(Date.parse(createdAt) + 14 * 86_400_000).toISOString();
  return { id, userId, kind: 'cliente', payload: { nome: 'X' }, status: 'pending', createdAt, updatedAt: createdAt, expiresAt, createdBy: { writerId: 'mcp-1' }, result: null, rejectReason: null };
}

async function setup(proposals: Proposal[] = []) {
  const fs = memoryFileSystem({ withMove: true });
  const s = seed();
  s.proposals = proposals;
  await fs.write(SYNC_FILENAME, text(JSON.stringify(s)));
  const ds = new FileDataSource(fs, { writerId: 'mcp-1', now: () => new Date(NOW), lock: { sleep: async () => {}, timeoutMs: 0 } });
  const syncDir = await mkdtemp(join(tmpdir(), 'pivella-mcp-'));
  const ctx: ToolContext = { ds, principal: { kind: 'local', writerId: 'mcp-1' }, now: () => new Date(NOW), client: 'test-client', syncDir };
  return { fs, ds, ctx, syncDir };
}

const parsedFile = (fs: MemoryFileSystem) => parseSyncFile(fromBytes(fs.files.get(SYNC_FILENAME) ?? null) ?? '', { now: NOW, writer: { id: 'x', kind: 'mcp' } }).snapshot;

async function call(ctx: ToolContext, name: string, args: unknown): Promise<ToolOutcome> {
  const def = TOOLS.find((t) => t.name === name);
  assert.ok(def, `tool ${name} registered`);
  return runTool(def, ctx, args);
}

async function ok(ctx: ToolContext, name: string, args: unknown): Promise<Record<string, unknown>> {
  const out = await call(ctx, name, args);
  assert.equal(out.isError, false, `${name} should succeed: ${JSON.stringify(out.error)}`);
  assert.equal(typeof out.text, 'string');
  return out.structured!;
}

async function fails(ctx: ToolContext, name: string, args: unknown): Promise<{ code: string; message: string; details?: Record<string, unknown> }> {
  const out = await call(ctx, name, args);
  assert.equal(out.isError, true, `${name} should fail`);
  return out.error!;
}

test('the registry exposes the nineteen tools of the contract', () => {
  assert.deepEqual(TOOLS.map((t) => t.name), [
    'list_users', 'get_config', 'list_clienti', 'list_fatture', 'get_fattura', 'list_work_logs', 'list_scadenze',
    'get_riepilogo_anno', 'get_giornate_per_cliente', 'list_proposals', 'get_proposal',
    'propose_work_log', 'propose_fattura', 'propose_cliente', 'propose_incasso', 'propose_scadenza_pagata', 'withdraw_proposal',
    'genera_fattura_xml', 'genera_fattura_cortesia',
  ]);
  for (const t of TOOLS) assert.ok(t.description.length > 10, `${t.name} has a description`);
});

test('invalid arguments fail with VALIDATION and the offending fields', async () => {
  const { ctx } = await setup();
  const err = await fails(ctx, 'get_config', { userId: 42 });
  assert.equal(err.code, 'VALIDATION');
  assert.ok(Array.isArray(err.details?.fields));
});

test('list_users returns the profiles without extra fields', async () => {
  const { ctx } = await setup();
  const out = await ok(ctx, 'list_users', {});
  assert.deepEqual(out.users, [{ id: 'u1', nome: 'Davide', color: '#123456', createdAt: T0 }, { id: 'u2', nome: 'Altro', createdAt: T0 }]);
});

test('get_config strips the logo and reports emittenteConfigurato and valute', async () => {
  const { ctx } = await setup();
  const out = await ok(ctx, 'get_config', { userId: 'u1' });
  const config = out.config as Record<string, unknown>;
  assert.equal(config.partitaIva, '01234567890');
  const courtesy = config.courtesyInvoice as Record<string, unknown>;
  assert.equal('logoBase64' in courtesy, false);
  assert.equal('logoMimeType' in courtesy, false);
  assert.equal(out.emittenteConfigurato, true);
  assert.deepEqual(out.valute, [{ codice: 'EUR', simbolo: '€' }, { codice: 'GBP', simbolo: '£' }]);
});

test('get_config for a profile without config returns null config and EUR', async () => {
  const { ctx } = await setup();
  const out = await ok(ctx, 'get_config', { userId: 'u2' });
  assert.equal(out.config, null);
  assert.equal(out.emittenteConfigurato, false);
  assert.deepEqual(out.valute, [{ codice: 'EUR', simbolo: '€' }]);
  assert.equal((await fails(ctx, 'get_config', { userId: 'zz' })).code, 'USER_NOT_FOUND');
});

test('list_clienti hides special clients unless asked, and paginates', async () => {
  const { ctx } = await setup();
  const out = await ok(ctx, 'list_clienti', { userId: 'u1' });
  assert.deepEqual((out.clienti as { id: string }[]).map((c) => c.id), ['c1', 'c2']);
  assert.equal(out.total, 2);
  assert.equal(out.hasMore, false);
  const withSpecial = await ok(ctx, 'list_clienti', { userId: 'u1', includeSpeciali: true, limit: 3 });
  assert.deepEqual((withSpecial.clienti as { id: string; nome: string; speciale?: boolean }[]).map((c) => [c.id, c.nome, c.speciale]), [['c1', 'Acme', undefined], ['c2', 'Beta', undefined], ['__vacation__', 'Ferie', true]]);
  assert.equal(withSpecial.total, 4);
  assert.equal(withSpecial.hasMore, true);
});

test('list_fatture filters by issue date and exposes emesso, incassato and daIncassare', async () => {
  const { ctx } = await setup();
  const out = await ok(ctx, 'list_fatture', { userId: 'u1', anno: 2026 });
  assert.deepEqual((out.fatture as { id: string; clienteNome: string }[]).map((f) => f.id), ['f1', 'f2', 'f3']);
  assert.deepEqual(out.totali, { importo: 1800, incassato: 1300, daIncassare: 500 });
  const unpaid = await ok(ctx, 'list_fatture', { userId: 'u1', incassata: false });
  assert.deepEqual((unpaid.fatture as { id: string }[]).map((f) => f.id), ['f2']);
  const paid = await ok(ctx, 'list_fatture', { userId: 'u1', incassata: true, clienteId: 'c2' });
  assert.deepEqual((paid.fatture as { id: string }[]).map((f) => f.id), ['f4', 'f3']);
  const range = await ok(ctx, 'list_fatture', { userId: 'u1', da: '2026-03-10', a: '2026-12-28' });
  assert.deepEqual((range.fatture as { id: string }[]).map((f) => f.id), ['f2', 'f3']);
  assert.equal((await fails(ctx, 'list_fatture', { userId: 'u1', da: '2026-03-10', a: '2026-03-09' })).code, 'VALIDATION');
});

test('fatture expose incassata and dataIncassoEffettiva with the app semantics', async () => {
  const { ctx } = await setup();
  const senzaData = (await ok(ctx, 'get_fattura', { userId: 'u2', fatturaId: 'f9' })).fattura as Record<string, unknown>;
  assert.equal(senzaData.incassata, true, 'dataIncasso assente vale incassata alla data di emissione');
  assert.equal(senzaData.dataIncassoEffettiva, '2026-02-01');
  const list = await ok(ctx, 'list_fatture', { userId: 'u1' });
  const byId = new Map((list.fatture as Array<Record<string, unknown>>).map((f) => [f.id, f]));
  assert.deepEqual([byId.get('f1')?.incassata, byId.get('f1')?.dataIncassoEffettiva], [true, '2026-01-20']);
  assert.deepEqual([byId.get('f2')?.incassata, byId.get('f2')?.dataIncassoEffettiva], [false, null]);
});

test('get_fattura resolves clienteNome and fails with NOT_FOUND across profiles', async () => {
  const { ctx } = await setup();
  const out = await ok(ctx, 'get_fattura', { userId: 'u1', fatturaId: 'f2' });
  assert.equal((out.fattura as { clienteNome: string }).clienteNome, 'Acme');
  assert.equal((await fails(ctx, 'get_fattura', { userId: 'u1', fatturaId: 'f9' })).code, 'NOT_FOUND');
});

test('list_work_logs sums per client, converting legacy ore and naming special clients', async () => {
  const { ctx } = await setup();
  const out = await ok(ctx, 'list_work_logs', { userId: 'u1', da: '2026-09-01', a: '2026-09-30' });
  assert.deepEqual((out.workLogs as { id: string }[]).map((w) => w.id), ['w1', 'w2', 'w3', 'w4']);
  assert.deepEqual(out.totaliPerCliente, [
    { clienteId: 'c1', clienteNome: 'Acme', giornate: 1.5, ore: 0 },
    { clienteId: 'c2', clienteNome: 'Beta', giornate: 0, ore: 3 },
    { clienteId: '__vacation__', clienteNome: 'Ferie', giornate: 1, ore: 0 },
  ]);
  const one = await ok(ctx, 'list_work_logs', { userId: 'u1', da: '2026-09-01', a: '2026-09-30', clienteId: 'c2' });
  assert.equal(one.total, 1);
  assert.equal((await fails(ctx, 'list_work_logs', { userId: 'u1', da: '2025-01-01', a: '2026-09-30' })).code, 'VALIDATION');
});

test('list_scadenze filters by year and unpaid and totals daPagare and pagato', async () => {
  const { ctx } = await setup();
  const out = await ok(ctx, 'list_scadenze', { userId: 'u1', annoVersamento: 2026 });
  assert.deepEqual((out.scadenze as { id: string }[]).map((s) => s.id), ['s1', 's2']);
  assert.deepEqual(out.totali, { daPagare: 100, pagato: 51 });
  const unpaid = await ok(ctx, 'list_scadenze', { userId: 'u1', soloNonPagate: true });
  assert.deepEqual((unpaid.scadenze as { id: string }[]).map((s) => s.id), ['s3', 's1']);
});

test('get_riepilogo_anno is computed on a cash basis and says so', async () => {
  const { ctx } = await setup();
  const out = await ok(ctx, 'get_riepilogo_anno', { userId: 'u1', anno: 2026 });
  assert.equal(out.criterio, 'cassa');
  assert.equal(out.anno, 2026);
  // f1 incassata nel 2026; f2 da incassare; f3 incassata nel 2027; f4 nel 2025.
  assert.equal(out.fatturato, 1000);
  assert.equal(out.numeroFatture, 1);
  assert.equal(out.coefficienteRedditivita, 67);
  assert.equal(out.redditoImponibile, 670);
  assert.equal(out.aliquotaApplicata, 0.15);
  const soglia = out.soglia as Record<string, unknown>;
  assert.equal(soglia.limite, 85000);
  assert.equal(soglia.stato, 'within_limit');
  assert.equal(soglia.rimanente, 84000);
  assert.ok(typeof out.impostaSostitutiva === 'number' && out.impostaSostitutiva > 0);
  assert.ok(typeof out.contributiPrevidenziali === 'number' && out.contributiPrevidenziali > 0);
  assert.equal(out.totaleStimato, Math.round(((out.impostaSostitutiva as number) + (out.contributiPrevidenziali as number)) * 100) / 100);
  assert.deepEqual(Object.keys(out.acconti as object), ['irpef', 'inps']);
  assert.match(out.nota as string, /per cassa/);
  const next = await ok(ctx, 'get_riepilogo_anno', { userId: 'u1', anno: 2027 });
  assert.equal(next.fatturato, 300);
  assert.equal((await fails(ctx, 'get_riepilogo_anno', { userId: 'u1', anno: 2026.5 })).code, 'VALIDATION');
});

test('get_riepilogo_anno without a config still answers with defaults', async () => {
  const { ctx } = await setup();
  const out = await ok(ctx, 'get_riepilogo_anno', { userId: 'u2', anno: 2026 });
  assert.equal(out.fatturato, 999);
  assert.equal(out.criterio, 'cassa');
});

test('get_giornate_per_cliente returns quantities only, with ids and totals', async () => {
  const { ctx } = await setup();
  const out = await ok(ctx, 'get_giornate_per_cliente', { userId: 'u1', da: '2026-09-01', a: '2026-09-30' });
  assert.deepEqual(out.perCliente, [
    { clienteId: 'c1', clienteNome: 'Acme', giornate: 1.5, ore: 0, workLogIds: ['w1', 'w2'] },
    { clienteId: 'c2', clienteNome: 'Beta', giornate: 0, ore: 3, workLogIds: ['w3'] },
    { clienteId: '__vacation__', clienteNome: 'Ferie', speciale: true, giornate: 1, ore: 0, workLogIds: ['w4'] },
  ]);
  assert.deepEqual(out.periodo, { da: '2026-09-01', a: '2026-09-30' });
  assert.deepEqual(out.totale, { giornate: 2.5, ore: 3 });
  for (const row of out.perCliente as Record<string, unknown>[]) {
    for (const key of Object.keys(row)) assert.ok(!/importo|tariffa|rate|amount|fattura/i.test(key), `no amounts: ${key}`);
  }
});

test('list_proposals and get_proposal expose expiry and fail on unknown ids', async () => {
  const { ctx } = await setup([pending('a', 'u1', NOW), pending('b', 'u1', OLD)]);
  const out = await ok(ctx, 'list_proposals', { userId: 'u1', status: 'expired' });
  assert.deepEqual((out.proposals as { id: string }[]).map((p) => p.id), ['b']);
  assert.equal(((await ok(ctx, 'get_proposal', { proposalId: 'a' })).proposal as { status: string }).status, 'pending');
  assert.equal((await fails(ctx, 'get_proposal', { proposalId: 'zz' })).code, 'NOT_FOUND');
});

test('propose_work_log writes a pending proposal with the fixed message and client', async () => {
  const { fs, ctx } = await setup();
  const out = await ok(ctx, 'propose_work_log', { userId: 'u1', clienteId: 'c1', data: '2026-09-10', tipo: 'giornata', quantita: 1, motivazione: 'ieri' });
  assert.equal(out.messaggio, "In attesa di conferma nell'app Pivella.");
  const p = out.proposal as Proposal;
  assert.equal(p.status, 'pending');
  assert.equal(p.kind, 'workLog');
  assert.deepEqual(p.payload, { clienteId: 'c1', data: '2026-09-10', tipo: 'giornata', quantita: 1 });
  assert.equal(p.motivazione, 'ieri');
  assert.deepEqual(p.createdBy, { writerId: 'mcp-1', client: 'test-client' });
  assert.deepEqual(parsedFile(fs).proposals.map((x) => x.id), [p.id]);
});

test('propose_work_log rejects a bad payload without writing', async () => {
  const { fs, ctx } = await setup();
  const err = await fails(ctx, 'propose_work_log', { userId: 'u1', clienteId: 'zz', data: '2026-09-10', tipo: 'giornata', quantita: 1 });
  assert.equal(err.code, 'VALIDATION');
  assert.deepEqual((err.details?.fields as { field: string }[]).map((f) => f.field), ['clienteId']);
  assert.equal(parsedFile(fs).proposals.length, 0);
});

test('propose_fattura returns an anteprima and never accepts a numero', async () => {
  const { ctx } = await setup();
  const righe = [{ descrizione: 'Consulenza', quantita: 2, prezzoUnitario: 500 }];
  const out = await ok(ctx, 'propose_fattura', { userId: 'u1', clienteId: 'c1', data: '2026-09-10', righe, valuta: 'GBP', tassoCambio: 0.8 });
  assert.deepEqual(out.anteprima, { totaleImponibile: 1000, totaleEUR: 1250, righe: [{ descrizione: 'Consulenza', quantita: 2, prezzoUnitario: 500, totale: 1000 }] });
  const p = out.proposal as Proposal;
  assert.equal(p.kind, 'fattura');
  assert.equal('numero' in p.payload, false);
  assert.equal((await fails(ctx, 'propose_fattura', { userId: 'u1', clienteId: 'c1', data: '2026-09-10', righe, numero: '07' })).code, 'VALIDATION');
  const noEmittente = await fails(ctx, 'propose_fattura', { userId: 'u2', clienteId: 'c9', data: '2026-09-10', righe });
  assert.deepEqual((noEmittente.details?.fields as { field: string }[]).map((f) => f.field), ['emittente']);
});

test('propose_fattura defaults an omitted new customer country to IT but rejects an incomplete seat', async () => {
  const { ctx, fs } = await setup();
  const cliente = { denominazione: 'Nuova', indirizzo: 'Via Roma', cap: '00100', comune: 'Roma' };
  const args = { userId: 'u1', data: '2026-09-10', righe: [{ descrizione: 'Consulenza', quantita: 1, prezzoUnitario: 50 }] };
  const out = await ok(ctx, 'propose_fattura', { ...args, nuovoCliente: cliente });
  const proposal = out.proposal as Proposal;
  assert.equal(proposal.kind, 'fattura');
  assert.deepEqual((proposal.payload as { nuovoCliente: unknown }).nuovoCliente, { ...cliente, nazione: 'IT' });
  const { comune: _comune, ...senzaComune } = cliente;
  const err = await fails(ctx, 'propose_fattura', { ...args, nuovoCliente: senzaComune });
  assert.equal(err.code, 'VALIDATION');
  assert.deepEqual((err.details?.fields as { field: string }[]).map((f) => f.field), ['nuovoCliente.comune']);
  assert.equal(parsedFile(fs).proposals.length, 1);
});

test('propose_cliente writes a tariff history and ignores billingStartDate', async () => {
  const { ctx } = await setup();
  const rateHistory = [{ rate: 50, billingUnit: 'ore' }, { dal: '2026-10-01', rate: 400, billingUnit: 'giornata' }];
  const out = await ok(ctx, 'propose_cliente', { userId: 'u1', nome: 'Gamma', rateHistory, billingStartDate: '2026-01-01' });
  assert.deepEqual((out.proposal as Proposal).payload, { nome: 'Gamma', rateHistory, nazione: 'IT' });

  const both = await fails(ctx, 'propose_cliente', { userId: 'u1', nome: 'Delta', rateHistory, rate: 50 });
  assert.deepEqual((both.details?.fields as { field: string }[]).map((f) => f.field), ['rate']);
  const extra = await fails(ctx, 'propose_cliente', { userId: 'u1', nome: 'Delta', rateHistory: [{ rate: 50, billingUnit: 'ore', valuta: 'EUR' }] });
  assert.equal(extra.code, 'VALIDATION');
  const sameDate = await fails(ctx, 'propose_cliente', { userId: 'u1', nome: 'Delta', rateHistory: [{ rate: 50, billingUnit: 'ore' }, { rate: 60, billingUnit: 'ore' }] });
  assert.deepEqual((sameDate.details?.fields as { field: string }[]).map((f) => f.field), ['rateHistory[1]']);
});

test('propose_cliente rejects duplicates with the existing id', async () => {
  const { ctx } = await setup();
  const out = await ok(ctx, 'propose_cliente', { userId: 'u1', nome: 'Gamma', rate: 300, billingUnit: 'ore' });
  assert.deepEqual((out.proposal as Proposal).payload, { nome: 'Gamma', rate: 300, billingUnit: 'ore', nazione: 'IT' });
  const dup = await fails(ctx, 'propose_cliente', { userId: 'u1', nome: 'ACME ' });
  assert.equal(dup.code, 'VALIDATION');
  assert.equal(dup.details?.clienteEsistenteId, 'c1');
});

test('propose_incasso follows the app semantics of incassato', async () => {
  const { ctx } = await setup();
  const out = await ok(ctx, 'propose_incasso', { userId: 'u1', fatturaId: 'f2', dataIncasso: '2026-09-10' });
  assert.equal((out.proposal as Proposal).kind, 'incasso');
  assert.equal((await fails(ctx, 'propose_incasso', { userId: 'u1', fatturaId: 'f1', dataIncasso: '2026-09-10' })).code, 'VALIDATION');
  assert.equal((await fails(ctx, 'propose_incasso', { userId: 'u1', fatturaId: 'f9', dataIncasso: '2026-09-10' })).code, 'NOT_FOUND');
  assert.equal((await fails(ctx, 'propose_incasso', { userId: 'u1', fatturaId: 'f2', dataIncasso: '2026-03-09' })).code, 'VALIDATION');
});

test('propose_scadenza_pagata accepts unpaid deadlines only', async () => {
  const { ctx } = await setup();
  const out = await ok(ctx, 'propose_scadenza_pagata', { userId: 'u1', scadenzaId: 's1', dataPagamento: '2026-06-30' });
  assert.equal((out.proposal as Proposal).kind, 'scadenzaPagata');
  assert.equal((await fails(ctx, 'propose_scadenza_pagata', { userId: 'u1', scadenzaId: 's2', dataPagamento: '2026-06-30' })).code, 'VALIDATION');
  assert.equal((await fails(ctx, 'propose_scadenza_pagata', { userId: 'u1', scadenzaId: 'zz', dataPagamento: '2026-06-30' })).code, 'NOT_FOUND');
});

test('motivazione longer than 500 characters is rejected', async () => {
  const { ctx } = await setup();
  const err = await fails(ctx, 'propose_scadenza_pagata', { userId: 'u1', scadenzaId: 's1', dataPagamento: '2026-06-30', motivazione: 'x'.repeat(501) });
  assert.equal(err.code, 'VALIDATION');
});

test('withdraw_proposal withdraws pending proposals and reports the rest', async () => {
  const { fs, ctx } = await setup([pending('a', 'u1', NOW), pending('b', 'u1', OLD)]);
  const out = await ok(ctx, 'withdraw_proposal', { proposalId: 'a' });
  assert.equal((out.proposal as Proposal).status, 'withdrawn');
  assert.equal(parsedFile(fs).proposals.find((p) => p.id === 'a')?.status, 'withdrawn');
  assert.equal((await fails(ctx, 'withdraw_proposal', { proposalId: 'b' })).code, 'PROPOSAL_NOT_PENDING');
  assert.equal((await fails(ctx, 'withdraw_proposal', { proposalId: 'zz' })).code, 'NOT_FOUND');
});

test('a missing sync file is SOURCE_UNAVAILABLE for every tool', async () => {
  const ds = new FileDataSource(memoryFileSystem(), { writerId: 'mcp-1' });
  const ctx: ToolContext = { ds, principal: { kind: 'local', writerId: 'mcp-1' }, now: () => new Date(NOW) };
  assert.equal((await fails(ctx, 'list_users', {})).code, 'SOURCE_UNAVAILABLE');
  assert.equal((await fails(ctx, 'withdraw_proposal', { proposalId: 'a' })).code, 'SOURCE_UNAVAILABLE');
});

test('fund configuration survives sync and MCP reports yearly deductions and missing-year warnings', async () => {
  const { ctx, fs } = await setup();
  const snapshot = seed();
  Object.assign(snapshot.config[0], {
    gestionePrevidenziale: 'cassa_ordinistica', cassaOrdinistica: 'inarcassa',
    contributiCassePerAnno: { inarcassa: {
      2025: { annui: 20, deducibili: 10 },
      2026: { annui: 200, deducibili: 100 },
    } },
  });
  await fs.write(SYNC_FILENAME, text(JSON.stringify(snapshot)));
  const current = await ok(ctx, 'get_riepilogo_anno', { userId: 'u1', anno: 2026 });
  assert.equal(current.contributiPrevidenziali, 200);
  assert.equal(current.contributiDeducibili, 100);
  assert.equal(current.impostaSostitutiva, 85.5);
  assert.match(current.entePrevidenziale as string, /Inarcassa/);
  assert.deepEqual(current.avvisi, []);
  assert.equal((current.acconti as { inps: number }).inps, 0);
  const previous = await ok(ctx, 'get_riepilogo_anno', { userId: 'u1', anno: 2025 });
  assert.equal(previous.contributiPrevidenziali, 20);
  assert.equal(previous.contributiDeducibili, 10);
  const missing = await ok(ctx, 'get_riepilogo_anno', { userId: 'u1', anno: 2027 });
  assert.match((missing.avvisi as string[])[0], /2027/);
  const config = await call(ctx, 'get_config', { userId: 'u1' });
  assert.match(config.text, /Inarcassa/);
});

test('get_fattura and list_fatture expose righe and haRighe, never the fiscal or bank snapshot', async () => {
  const { ctx, fs } = await setup();
  const snapshot = parsedFile(fs);
  const invoice = snapshot.fatture[0];
  const publicKeys = [...Object.keys(invoice), 'incassata', 'dataIncassoEffettiva', 'haRighe'].sort();
  invoice.cedente = { source: 'xml', partitaIva: '11222333444', emittente: { codiceFiscale: '11222333444', email: 'cedente@example.test' }, pagamenti: [{ iban: 'IT60X0542811101000000123456' }] };
  invoice.riepilogoMonetarioXml = { divisa: 'EUR', totale: 1012, imponibile: 1000, imposta: 12 };
  await fs.write(SYNC_FILENAME, text(JSON.stringify(snapshot)));
  const one = await ok(ctx, 'get_fattura', { userId: 'u1', fatturaId: 'f1' });
  assert.deepEqual(Object.keys(one.fattura as object).sort(), publicKeys);
  assert.deepEqual((one.fattura as { righe: unknown }).righe, [{ descrizione: 'Sviluppo', quantita: 2, prezzoUnitario: 500 }]);
  assert.equal((one.fattura as { haRighe: boolean }).haRighe, true);
  const list = await ok(ctx, 'list_fatture', { userId: 'u1', anno: 2026 });
  const fatture = list.fatture as Array<{ id: string; haRighe: boolean }>;
  assert.equal(fatture.find((f) => f.id === 'f2')!.haRighe, false);
  assert.deepEqual(Object.keys(fatture.find((f) => f.id === 'f1')!).sort(), publicKeys);
});

test('genera_fattura_xml writes the XML into documenti/<anno> without touching the sync file', async () => {
  const { ctx, fs, syncDir } = await setup();
  const before = fs.files.get(SYNC_FILENAME);
  const out = await ok(ctx, 'genera_fattura_xml', { userId: 'u1', fatturaId: 'f1' });
  const percorso = out.percorso as string;
  assert.ok(percorso.startsWith(join(syncDir, 'documenti', '2026')));
  assert.match(percorso, /IT01234567890_[A-Z0-9]{5}\.xml$/);
  const xml = await readFile(percorso, 'utf8');
  assert.match(xml, /<Descrizione>Sviluppo<\/Descrizione>/);
  assert.equal(out.fallbackRighe, false);
  assert.equal(fs.files.get(SYNC_FILENAME), before);
});

test('genera_fattura_xml on an invoice without righe uses the fallback and says so', async () => {
  const { ctx } = await setup();
  const out = await ok(ctx, 'genera_fattura_xml', { userId: 'u1', fatturaId: 'f2' });
  assert.equal(out.fallbackRighe, true);
  assert.ok((out.avvisi as string[]).some((a) => /riga unica/.test(a)));
});

test('genera_fattura_cortesia writes a PDF, never overwriting, into the chosen folder', async () => {
  const { ctx, syncDir } = await setup();
  const cartella = join(syncDir, 'altrove');
  const a = await ok(ctx, 'genera_fattura_cortesia', { userId: 'u1', fatturaId: 'f1', cartella, lingua: 'en' });
  const b = await ok(ctx, 'genera_fattura_cortesia', { userId: 'u1', fatturaId: 'f1', cartella });
  assert.equal(a.percorso, join(cartella, 'fattura-cortesia-01-2026.pdf'));
  assert.equal(b.percorso, join(cartella, 'fattura-cortesia-01-2026-2.pdf'));
  assert.equal((await readFile(a.percorso as string)).subarray(0, 4).toString('latin1'), '%PDF');
  assert.equal((await readdir(cartella)).length, 2);
});

test('genera tools reject a relative cartella without writing anything', async () => {
  const { ctx, syncDir } = await setup();
  const err = await fails(ctx, 'genera_fattura_xml', { userId: 'u1', fatturaId: 'f1', cartella: 'documenti/2026' });
  assert.equal(err.code, 'VALIDATION');
  assert.deepEqual((await readdir(join(syncDir, 'documenti')).catch(() => [])), []);
});

test('genera tools expand a ~ cartella under the homedir', async () => {
  const { ctx } = await setup();
  const sotto = `pivella-mcp-test-${Date.now()}`;
  const cartella = `~/${sotto}`;
  try {
    const out = await ok(ctx, 'genera_fattura_xml', { userId: 'u1', fatturaId: 'f1', cartella });
    const percorso = out.percorso as string;
    assert.ok(percorso.startsWith(join(homedir(), sotto) + sep), percorso);
  } finally {
    await rm(join(homedir(), sotto), { recursive: true, force: true });
  }
});

test('genera tools fail without writing when the emittente is incomplete or the invoice is missing', async () => {
  const { ctx, syncDir, fs } = await setup();
  const snap = parsedFile(fs);
  snap.config[0] = { ...snap.config[0], partitaIva: '' };
  await fs.write(SYNC_FILENAME, text(JSON.stringify(snap)));
  const err = await fails(ctx, 'genera_fattura_xml', { userId: 'u1', fatturaId: 'f1' });
  assert.equal(err.code, 'VALIDATION');
  assert.ok((err.details?.campi as string[]).includes('partitaIva'));
  const missing = await fails(ctx, 'genera_fattura_cortesia', { userId: 'u1', fatturaId: 'nope' });
  assert.equal(missing.code, 'NOT_FOUND');
  await assert.rejects(readdir(join(syncDir, 'documenti')));
});

test('genera tools need a sync folder', async () => {
  const { ctx } = await setup();
  const err = await fails({ ...ctx, syncDir: undefined }, 'genera_fattura_xml', { userId: 'u1', fatturaId: 'f1' });
  assert.equal(err.code, 'VALIDATION');
});

test('get_riepilogo_anno deducts INPS on a cash basis with the same resolver as the app', async () => {
  const { ctx, fs } = await setup();
  const snapshot = seed();
  // s2: saldo INPS 2025 pagato il 30/6/2026 (capitale 50, interessi 1). Si aggiungono un acconto
  // pagato a cavallo d'anno, uno pagato senza data e uno non pagato.
  snapshot.scadenze.push(
    { id: 's4', userId: 'u1', visibleId: 'v4', annoRiferimento: 2025, annoVersamento: 2025, date: '2025-12-01', tipo: 'acconto_inps', label: 'Secondo Acconto INPS', importo: 30, interessi: 0, totale: 30, pagato: true, dataPagamento: '2026-01-05' },
    { id: 's5', userId: 'u1', visibleId: 'v5', annoRiferimento: 2026, annoVersamento: 2026, date: '2026-06-30', tipo: 'acconto_inps', label: 'Primo Acconto INPS', importo: 70, interessi: 0, totale: 70, pagato: true },
    { id: 's6', userId: 'u1', visibleId: 'v6', annoRiferimento: 2026, annoVersamento: 2026, date: '2026-11-30', tipo: 'acconto_inps', label: 'Secondo Acconto INPS', importo: 90, interessi: 0, totale: 90, pagato: false },
  );
  await fs.write(SYNC_FILENAME, text(JSON.stringify(snapshot)));

  const config = snapshot.config[0];
  const atteso = calcolaFiscale(1000, 67, 0.15, getInpsCalculationInput(config, 2026), risolviDeduzioneInps(config, 2026, snapshot.scadenze).contributiVersati);
  const cassa = await ok(ctx, 'get_riepilogo_anno', { userId: 'u1', anno: 2026 });
  // 80 versati nel 2026 (s2 e s4) + 90 previsti nel piano 2026 (s6, non ancora pagato).
  assert.equal(cassa.contributiDeducibili, 170);
  assert.equal(cassa.impostaSostitutiva, atteso.irpef);
  assert.equal(cassa.contributiPrevidenziali, atteso.inps);
  const dettaglio = cassa.deduzioneContributi as Record<string, unknown>;
  assert.equal(dettaglio.fonte, 'scadenze');
  assert.equal(dettaglio.previsionale, false);
  assert.equal(dettaglio.stimato, true);
  assert.equal(dettaglio.versamentiPrevisti, 1);
  assert.equal(dettaglio.versamentiSenzaData, 1);
  assert.match((cassa.avvisi as string[]).join(' '), /data di pagamento/);

  Object.assign(snapshot.config[0], { contributiInpsVersatiManuali: { 2026: 0 } });
  await fs.write(SYNC_FILENAME, text(JSON.stringify(snapshot)));
  const zero = await ok(ctx, 'get_riepilogo_anno', { userId: 'u1', anno: 2026 });
  assert.equal(zero.contributiDeducibili, 0);
  assert.equal((zero.deduzioneContributi as Record<string, unknown>).fonte, 'manuale');

  Object.assign(snapshot.config[0], { deduzioneInpsModalita: 'competenza' });
  await fs.write(SYNC_FILENAME, text(JSON.stringify(snapshot)));
  const competenza = await ok(ctx, 'get_riepilogo_anno', { userId: 'u1', anno: 2026 });
  assert.equal(competenza.contributiDeducibili, competenza.contributiPrevidenziali);
  assert.equal(competenza.contributiPrevidenziali, cassa.contributiPrevidenziali);
  assert.equal((competenza.deduzioneContributi as Record<string, unknown>).previsionale, true);
  assert.equal((competenza.deduzioneContributi as Record<string, unknown>).criterio, 'competenza');

  // Il criterio degli incassi resta per cassa; la nota descrive a parte la deduzione.
  assert.equal(cassa.criterio, 'cassa');
  assert.equal(competenza.criterio, 'cassa');
  assert.match(cassa.nota as string, /fatturato calcolato per cassa.*dedotti per cassa, dalle scadenze INPS/);
  assert.match(competenza.nota as string, /fatturato calcolato per cassa.*per competenza.*previsionale/);
  assert.doesNotMatch(competenza.nota as string, /dedotti per cassa/);
});

test('get_riepilogo_anno reports the cash set-aside with the same function as the Dashboard', async () => {
  const { ctx } = await setup();
  const out = await ok(ctx, 'get_riepilogo_anno', { userId: 'u1', anno: 2026 });
  const a = out.accantonamento as { dovuto: { totale: number }; acconti: { totale: number }; saldo: { totale: number }; accontiSuccessivi: { totale: number }; totale: number };
  assert.equal(a.dovuto.totale, out.totaleStimato);
  assert.equal(a.saldo.totale, Math.round((a.dovuto.totale - a.acconti.totale) * 100) / 100);
  assert.equal(a.totale, Math.round((a.saldo.totale + a.accontiSuccessivi.totale) * 100) / 100);
});

test('genera_fattura_xml uses saved denomination and VAT instead of the current profile and writes no XML for an incomplete customer', async () => {
  const { ctx, fs, syncDir } = await setup();
  const snap = parsedFile(fs);
  snap.fatture[0].cedente = {
    source: 'xml', partitaIvaPaese: 'FR', partitaIva: '11222333444', regimeFiscale: 'RF19',
    emittente: { denominazione: 'Studio originale', codiceFiscale: '11222333444', indirizzo: 'Via Roma', cap: '00100', comune: 'Roma', nazione: 'IT' },
    pagamenti: [
      { method: 'MP05', currency: 'EUR', amount: 300, iban: 'GB33BUKB20201555555555', accountHolder: 'Conto A' },
      { method: 'MP05', currency: 'EUR', amount: 700, iban: 'IT60X0542811101000000123456', accountHolder: 'Conto B' },
    ],
  };
  snap.config[0].partitaIva = '';
  await fs.write(SYNC_FILENAME, text(JSON.stringify(snap)));
  const xml = await ok(ctx, 'genera_fattura_xml', { userId: 'u1', fatturaId: 'f1' });
  assert.match(xml.percorso as string, /FR11222333444_\w+\.xml$/);
  const contenuto = await readFile(xml.percorso as string, 'utf8');
  assert.match(contenuto, /<CedentePrestatore>[\s\S]*?<Denominazione>Studio originale<\/Denominazione>/);
  assert.doesNotMatch(contenuto, /<DatiPagamento>/);
  const pdf = await ok(ctx, 'genera_fattura_cortesia', { userId: 'u1', fatturaId: 'f1' });
  assert.equal((await readFile(pdf.percorso as string)).subarray(0, 4).toString('latin1'), '%PDF');

  const dir = join(syncDir, 'non-scrivere');
  snap.fatture[0].cedente.regimeFiscale = 'RF01';
  await fs.write(SYNC_FILENAME, text(JSON.stringify(snap)));
  const regime = await fails(ctx, 'genera_fattura_xml', { userId: 'u1', fatturaId: 'f1', cartella: dir });
  assert.equal(regime.code, 'VALIDATION');
  assert.match(regime.message, /regime fiscale RF01.*non è supportato/);
  await assert.rejects(readdir(dir), { code: 'ENOENT' });
  delete snap.fatture[0].cedente.regimeFiscale;
  await fs.write(SYNC_FILENAME, text(JSON.stringify(snap)));
  const assente = await fails(ctx, 'genera_fattura_xml', { userId: 'u1', fatturaId: 'f1', cartella: dir });
  assert.equal(assente.code, 'VALIDATION');
  assert.match(assente.message, /non prova il regime fiscale RF19/);
  await assert.rejects(readdir(dir), { code: 'ENOENT' });
  snap.fatture[0].cedente.regimeFiscale = 'RF19';
  for (const clienti of [snap.clienti.map(c => c.id === 'c1' ? { ...c, cap: 'ERR', nazione: '' } : c), snap.clienti.filter(c => c.id !== 'c1')]) {
    await fs.write(SYNC_FILENAME, text(JSON.stringify({ ...snap, clienti })));
    const err = await fails(ctx, 'genera_fattura_xml', { userId: 'u1', fatturaId: 'f1', cartella: dir });
    assert.equal(err.code, 'VALIDATION');
    assert.match(err.message, /Sede del cliente non valida/);
    assert.ok((err.details?.campi as string[]).includes('cliente.cap'));
    await assert.rejects(readdir(dir), { code: 'ENOENT' });
  }
});
