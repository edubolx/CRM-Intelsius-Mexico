import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMovement, defaultReturnDate } from '../src/components/inventory/movementModel.js';

const items = [{ sku: 'BOX', tracks_content: true }, { sku: 'GEL', tracks_content: false }];
const line = { sku: 'BOX', qty: '2', location: 'A', condition: 'disponible', content: 'vacia', available: 5, to_location: '', to_condition: 'disponible', to_content: 'vacia' };
const form = { type: 'venta', date: '2026-12-29', client_name: ' acme ', document: 'F1', reason: '', notes: '', expected_return: '', origin_op: '', lines: [line] };
const build = (values, extra = {}) => buildMovement({ ...form, ...values }, { items, companies: [{ id: 'c1', name: 'Acme' }], requestId: 'r', ...extra });

test('sale links the CRM company and sends one integer line', () => {
  const payload = build({});
  assert.equal(payload.client_id, 'c1');
  assert.equal(payload.client_name, 'Acme');
  assert.deepEqual(payload.lines, [{ sku: 'BOX', qty: 2, condition: 'disponible', content: 'vacia', location: 'A' }]);
  assert.equal(build({ client_name: 'Otro' }).client_id, null);
});

test('invalid movements explain what is missing', () => {
  assert.throws(() => build({ client_name: '' }), /cliente/);
  assert.throws(() => build({ lines: [{ ...line, qty: '1.5' }] }), /entero/);
  assert.throws(() => build({ lines: [{ ...line, qty: '6' }] }), /solo hay 5/);
  assert.throws(() => build({ type: 'ajuste_salida' }), /motivo/);
  assert.throws(() => build({ type: 'transferencia' }), /destino/);
  assert.throws(() => build({ type: 'ajuste_entrada', reason: 'x', lines: [{ ...line, available: null, content: '' }] }), /acumuladores/);
  assert.throws(() => build({ type: 'renta_retorno', lines: [{ ...line, qty: '0' }] }), /al menos un producto/);
});

test('returns skip lines with zero and loans default to 30 days', () => {
  const payload = build({ type: 'prestamo_retorno', origin_op: '7', lines: [{ ...line, location: '', to_location: 'A', to_condition: 'danado' }, { ...line, qty: '' }] });
  assert.equal(payload.origin_op, 7);
  assert.equal(payload.client_name, '');
  assert.deepEqual(payload.lines, [{ sku: 'BOX', qty: 2, condition: 'disponible', content: 'vacia', to_location: 'A', to_condition: 'danado', to_content: 'vacia' }]);
  assert.equal(defaultReturnDate('prestamo_salida', '2026-12-29'), '2027-01-28');
  assert.equal(defaultReturnDate('renta_salida', '2026-12-29'), '');
});
