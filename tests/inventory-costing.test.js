import test from 'node:test';
import assert from 'node:assert/strict';
import { buildReport, landImport, outstandingRentals } from '../src/components/inventory/inventoryCosting.js';
import { buildAccountingSheets, reportNotes } from '../src/components/inventory/accountingWorkbook.js';
import { countPieces, groupKits } from '../src/components/inventory/kits.js';

const items = [{ sku: 'BOX', description: 'Caja', unit: 'pieza' }, { sku: 'GEL', description: 'Gel', unit: 'set' }];
const locations = [{ code: 'A', name: 'Bodega A', kind: 'bodega' }, { code: 'B', name: 'Bodega B', kind: 'bodega' }, { code: 'EN_RENTA', name: 'En renta', kind: 'renta' }];
const op = (id, type, op_date, entries, extra = {}) => ({ id, type, op_date, document: '', client_name: '', reason: '', notes: '', created_by_name: 'x', origin_op: null, reverses_op: null, import_id: null, ...extra,
  entries: entries.map(([sku, location, qty], index) => ({ id: id * 10 + index, sku, location, qty, condition: 'disponible', content: 'no_aplica', note: '' })) });
const imp = (id, kind, lines, extra = {}) => ({ id, kind, pedimento: id, import_date: '2026-01-05', supplier: '', invoice: '', currency: 'USD', fx_rate: '20', iva_mxn: '0', cancelled_at: null, lines, ...extra });
const world = (operations, imports = []) => ({ items, locations, operations, imports });
const pick = (report, sku) => report.rows.find(row => row.sku === sku);

test('landed cost prorates expenses by value, excludes IVA and never loses a cent', () => {
  const landed = landImport(imp('p', 'entrada', [{ sku: 'BOX', qty: 3, unit_cost: '10' }, { sku: 'GEL', qty: 3, unit_cost: '5' }], { freight_mxn: '100', agent_mxn: '0.01', iva_mxn: '9999' }));
  assert.equal(landed.merchandiseCents, 90000);
  assert.deepEqual(landed.lines.map(line => line.extraCents), [6667, 3334]);
  assert.equal(landed.lines.reduce((sum, line) => sum + line.totalCents, 0), 100001);
});

test('average cost: opening from historical imports, new import, sale and adjustment tie out', () => {
  const report = buildReport(world([
    op(1, 'inventario_inicial', '2026-01-01', [['BOX', 'A', 10]]),
    op(2, 'importacion', '2026-02-01', [['BOX', 'A', 10]], { import_id: 'new' }),
    op(3, 'venta', '2026-02-02', [['BOX', 'A', -5]]),
    op(4, 'ajuste_salida', '2026-02-03', [['BOX', 'A', -1]]),
  ], [imp('old', 'historica', [{ sku: 'BOX', qty: 20, unit_cost: '5' }]), imp('new', 'entrada', [{ sku: 'BOX', qty: 10, unit_cost: '10' }])]), '2026-01-01', '2026-12-31');
  const row = pick(report, 'BOX');
  assert.deepEqual([row.opening.cents, row.imports.cents, row.sales.cents, row.adjustments.cents], [100000, 200000, -75000, -15000]);
  assert.deepEqual(row.final, { qty: 14, cents: 210000 });
  assert.equal(row.unitCents, 15000);
  assert.deepEqual(report.pendingSkus, []);
});

test('renting, returning and transferring never change owned units or value', () => {
  const operations = [
    op(1, 'inventario_inicial', '2026-01-01', [['BOX', 'A', 10]]),
    op(2, 'renta_salida', '2026-01-02', [['BOX', 'A', -4], ['BOX', 'EN_RENTA', 4]], { client_name: 'Cliente' }),
    op(3, 'renta_retorno', '2026-01-03', [['BOX', 'EN_RENTA', -1], ['BOX', 'B', 1]], { origin_op: 2 }),
    op(4, 'transferencia', '2026-01-04', [['BOX', 'A', -2], ['BOX', 'B', 2]]),
  ];
  const report = buildReport(world(operations, [imp('old', 'historica', [{ sku: 'BOX', qty: 10, unit_cost: '3.333' }])]), '2026-01-02', '2026-01-31');
  const row = pick(report, 'BOX');
  assert.deepEqual(row.initial, row.final);
  assert.equal(report.stock.reduce((sum, line) => sum + line.cents, 0), row.final.cents);
  assert.deepEqual(outstandingRentals({ operations, locations }).map(({ operation, lines }) => [operation.id, lines[0].qty]), [[2, 3]]);
});

test('unknown cost stays pending instead of showing a partial value', () => {
  const report = buildReport(world([
    op(1, 'inventario_inicial', '2026-01-01', [['BOX', 'A', 10], ['GEL', 'A', 2]]),
    op(2, 'venta', '2026-01-02', [['BOX', 'A', -1]]),
  ], [imp('old', 'historica', [{ sku: 'GEL', qty: 1, unit_cost: '1' }])]), '2026-01-01', '2026-01-31');
  assert.equal(pick(report, 'BOX').final.cents, null);
  assert.equal(pick(report, 'BOX').sales.cents, null);
  assert.deepEqual(report.pendingSkus, ['BOX']);
  assert.equal(report.totals.final.pendingQty, 9);
  assert.equal(report.totals.final.cents, 4000);
  assert.match(reportNotes(report)[0], /REPORTE INCOMPLETO.*BOX/);
  assert.ok(reportNotes(report).some(note => /GEL.*1 de las 2/.test(note)));
});

test('a later cancellation leaves the earlier period untouched and restores the original cost', () => {
  const data = world([
    op(1, 'inventario_inicial', '2026-01-01', [['BOX', 'A', 3]]),
    op(2, 'venta', '2026-01-10', [['BOX', 'A', -1]]),
    op(3, 'reverso', '2026-02-01', [['BOX', 'A', 1]], { reverses_op: 2 }),
  ], [imp('old', 'historica', [{ sku: 'BOX', qty: 3, unit_cost: '1.6667' }])]);
  const january = pick(buildReport(data, '2026-01-01', '2026-01-31'), 'BOX');
  const february = pick(buildReport(data, '2026-02-01', '2026-02-28'), 'BOX');
  assert.deepEqual(january.final, february.initial);
  assert.equal(february.sales.cents, -january.sales.cents);
  assert.equal(february.final.cents, january.opening.cents);
});

test('selling every unit leaves zero value even with uneven cents', () => {
  const report = buildReport(world([
    op(1, 'inventario_inicial', '2026-01-01', [['BOX', 'A', 3]]),
    ...[2, 3, 4].map(id => op(id, 'venta', '2026-01-02', [['BOX', 'A', -1]])),
  ], [imp('old', 'historica', [{ sku: 'BOX', qty: 3, unit_cost: '0.0167' }])]), '2026-01-01', '2026-01-31');
  const row = pick(report, 'BOX');
  assert.deepEqual(row.final, { qty: 0, cents: 0 });
  assert.equal(row.opening.cents + row.sales.cents, 0);
});

test('workbook sheets carry the same totals as the report', () => {
  const data = world([
    op(1, 'inventario_inicial', '2026-01-01', [['BOX', 'A', 10]]),
    op(2, 'venta', '2026-01-02', [['BOX', 'A', -4]], { client_name: 'Cliente', document: 'F-1' }),
  ], [imp('old', 'historica', [{ sku: 'BOX', qty: 10, unit_cost: '5' }])]);
  const report = buildReport(data, '2026-01-01', '2026-01-31');
  const sheets = Object.fromEntries(buildAccountingSheets(data, report, { generatedAt: 'hoy', generatedBy: 'yo' }).map(sheet => [sheet.sheet, sheet.data]));
  assert.deepEqual(Object.keys(sheets), ['Resumen', 'Valuación', 'Existencias', 'Movimientos', 'Importaciones', 'Costo de ventas', 'Con clientes']);
  assert.equal(sheets.Existencias[1][7].value, 600);
  assert.equal(sheets['Costo de ventas'][1][7].value, 400);
  assert.equal(sheets['Valuación'].at(-1)[14].value, 600);
  for (const [name, rows] of Object.entries(sheets)) if (name !== 'Resumen') assert.ok(rows.every(row => row.length === rows[0].length), name);
});

const kitItems = [{ sku: 'BOX', description: 'Orca', tracks_content: true, kit: '23' }, { sku: 'COLD', description: 'Acumuladores fríos', tracks_content: false, kit: '23' }, { sku: 'WARM', description: 'Acumuladores', tracks_content: false, kit: '23' }, { sku: 'BIO', description: 'Bio', tracks_content: true, kit: null }];
const at = (sku, content, qty, cents, location = 'A') => ({ sku, location, condition: 'disponible', content, qty, cents });

test('a cooler with its set is one piece and keeps the value of both', () => {
  const rows = [at('BOX', 'con_acumuladores', 3, 1000), at('BOX', 'vacia', 1, 333), at('COLD', 'en_hielera', 1, 70), at('WARM', 'en_hielera', 2, 101), at('WARM', 'no_aplica', 4, 200), at('BIO', 'con_acumuladores', 2, 50), at('BOX', 'con_acumuladores', 1, null, 'B'), at('COLD', 'en_hielera', 1, 70, 'B')];
  const grouped = groupKits(rows, kitItems);
  assert.deepEqual(grouped.map(row => [row.location, row.form, row.sku, row.set, row.qty, row.cents]), [
    ['A', 'completa', 'BOX', 'COLD', 1, 403], ['A', 'completa', 'BOX', 'WARM', 2, 768], ['A', 'vacia', 'BOX', '', 1, 333],
    ['A', 'suelto', 'WARM', '', 4, 200], ['A', 'completa', 'BIO', '', 2, 50], ['B', 'completa', 'BOX', 'COLD', 1, null]]);
  assert.equal(countPieces(grouped), 11);
  assert.equal(countPieces(groupKits([at('WARM', 'en_hielera', 2, 9)], kitItems)), 2);
});
