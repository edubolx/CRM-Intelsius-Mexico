// The rules below run against a real, disposable PostgreSQL. Point INVENTORY_TEST_PSQL at a psql
// command for a database that has Supabase's auth schema and roles, supabase_schema.sql and every migration
// up to 2026-12-29_inventory_kits.sql (except 2026-12-29_crm_close_tables.sql).
// Without it only the static checks run. Never use the CRM database: the test writes rows.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

const sql = readFileSync(new URL('../migrations/2026-12-29_inventory_module.sql', import.meta.url), 'utf8');

test('inventory migration is additive and closed to the anon key', () => {
  assert.doesNotMatch(sql, /DROP\s+TABLE|DROP\s+COLUMN|TRUNCATE|ALTER\s+TABLE\s+public\.(?!inv_|%I)/i);
  assert.doesNotMatch(sql, /\bTO\s+(anon|public)\b|USING\s*\(true\)/i);
  assert.match(sql, /REVOKE ALL ON public\.%I FROM PUBLIC, anon, authenticated/);
  assert.match(sql, /REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated/);
  for (const [, name, body] of sql.matchAll(/FUNCTION public\.(\w+)\([\s\S]*?(AS \$\$|SECURITY DEFINER[^\n]*)/g)) {
    if (body.startsWith('SECURITY')) assert.match(body, /SET search_path = ''/, name);
  }
});

const psql = process.env.INVENTORY_TEST_PSQL?.split(' ');
const run = script => execFileSync(psql[0], [...psql.slice(1), '-v', 'ON_ERROR_STOP=1', '-qtA'], { input: script, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
const as = (user, statement) => run(`BEGIN; SET LOCAL ROLE ${user ? 'authenticated' : 'anon'};
  SET LOCAL request.jwt.claims = '${JSON.stringify({ sub: user || '' })}'; ${statement}; COMMIT;`);
const json = value => `'${JSON.stringify(value).replaceAll("'", "''")}'::jsonb`;
const fails = (action, pattern) => assert.throws(action, error => { assert.match(error.stderr, pattern); return true; });

test('ledger rules hold in PostgreSQL', { skip: !psql && 'INVENTORY_TEST_PSQL is not set' }, () => {
  const [admin, operator, accountant, stranger] = [1, 2, 3, 4].map(() => randomUUID());
  const sku = `T${Date.now()}`, bulk = `${sku}G`, A = `${sku}A`, B = `${sku}B`;
  const person = (id, name) => `('${id}','${name}-${sku}@test.mx',now())`;
  const email = name => `${name}-${sku}@test.mx`.toLowerCase();
  run(`INSERT INTO auth.users(id,email,email_confirmed_at) VALUES ${person(admin, 'Admin')},${person(operator, 'Operador')},${person(accountant, 'Contador')},${person(stranger, 'Nadie')};
    INSERT INTO crm_members(email,name,role) VALUES ('${email('admin')}','Admin','admin'),('${email('operador')}','Operador','operador'),('${email('contador')}','Contador','contador');
    INSERT INTO inv_locations(code,name) VALUES ('${A}','A'),('${B}','B');
    INSERT INTO inv_items(sku,description,tracks_content) VALUES ('${sku}','Caja',true),('${bulk}','Gel',false);`);
  const move = (user, values, line = {}) => as(user, `SELECT inv_register_movement(${json({ request_id: randomUUID(), date: '2026-01-10', client_name: 'Cliente', reason: 'prueba', ...values,
    lines: [{ sku, qty: 1, location: A, condition: 'disponible', content: 'vacia', ...line }] })})`);
  const stock = (location, extra = '') => Number(run(`SELECT coalesce(sum(qty),0) FROM inv_balances WHERE sku='${sku}' AND location='${location}' ${extra}`));

  // Access
  fails(() => as(null, 'SELECT * FROM inv_items'), /permission denied/);
  fails(() => move(null, { type: 'venta' }), /permission denied/);
  assert.equal(as(stranger, 'SELECT count(*) FROM inv_items'), '0');
  fails(() => move(stranger, { type: 'venta' }), /no tiene permiso/);
  fails(() => move(accountant, { type: 'venta' }), /no tiene permiso/);
  assert.notEqual(as(accountant, 'SELECT count(*) FROM inv_items'), '0');
  fails(() => move(operator, { type: 'inventario_inicial' }), /no tiene permiso/);
  fails(() => as(admin, `INSERT INTO crm_members(email,name,role) VALUES ('${email('nadie')}','x','admin')`), /permission denied/);
  fails(() => as(admin, 'UPDATE inv_balances SET qty = 99'), /permission denied/);

  // Opening, retries and basic validation
  const request_id = randomUUID();
  const opening = move(admin, { type: 'inventario_inicial', request_id }, { qty: 10 });
  assert.equal(move(admin, { type: 'inventario_inicial', request_id }, { qty: 10 }), opening);
  assert.equal(stock(A), 10);
  fails(() => run('DELETE FROM inv_entries'), /no se modifica/);
  fails(() => move(operator, { type: 'venta' }, { qty: 11 }), /Existencia insuficiente/);
  fails(() => move(operator, { type: 'venta' }, { qty: 1.5 }), /entero/);
  fails(() => move(operator, { type: 'venta', client_name: '' }), /cliente es obligatorio/);
  fails(() => move(operator, { type: 'ajuste_salida', reason: ' ' }), /motivo es obligatorio/);
  fails(() => move(operator, { type: 'venta', date: '2026-01-09' }), /quedaría en negativo/);
  fails(() => move(operator, { type: 'venta', date: '2999-01-01' }), /futura/);
  fails(() => move(operator, { type: 'venta' }, { location: 'EN_RENTA' }), /bodega válida/);
  fails(() => move(operator, { type: 'ajuste_entrada' }, { content: 'no_aplica' }), /contenido/);
  assert.equal(stock(A), 10);

  // Transfer, rental, partial return, over-return
  move(operator, { type: 'transferencia' }, { qty: 3, to_location: B });
  assert.deepEqual([stock(A), stock(B)], [7, 3]);
  const rental = move(operator, { type: 'renta_salida', expected_return: '2026-02-01' }, { qty: 4 });
  const other = move(operator, { type: 'renta_salida' }, { qty: 2 });
  assert.deepEqual([stock(A), stock('EN_RENTA')], [1, 6]);
  const back = move(operator, { type: 'renta_retorno', origin_op: rental }, { qty: 1, to_location: B, to_condition: 'danado', to_content: 'vacia' });
  assert.equal(stock(B, "AND condition='danado'"), 1);
  assert.equal(run(`SELECT client_name FROM inv_operations WHERE id=${back}`), 'Cliente');
  fails(() => move(operator, { type: 'renta_retorno', origin_op: rental }, { qty: 4, to_location: B }), /más piezas/);
  fails(() => move(operator, { type: 'prestamo_retorno', origin_op: rental }, { to_location: B }), /Selecciona la salida/);

  // Reversals
  const reverse = (user, op, date = '2026-01-20') => as(user, `SELECT inv_reverse_operation('${randomUUID()}', ${op}, '${date}', 'error')`);
  fails(() => reverse(operator, rental), /retornos/);
  fails(() => reverse(operator, other, '2026-01-01'), /anterior/);
  reverse(operator, other);
  fails(() => reverse(operator, other), /ya fue cancelado/);
  reverse(operator, back); reverse(operator, rental);
  assert.deepEqual([stock(A), stock(B), stock('EN_RENTA')], [7, 3, 0]);
  fails(() => reverse(operator, opening), /no tiene permiso/);
  move(operator, { type: 'cambio_estado', date: '2026-01-20' }, { qty: 2, to_content: 'con_acumuladores' });
  assert.equal(stock(A, "AND content='con_acumuladores'"), 2);

  // Imports
  const importId = randomUUID();
  const base = { request_id: importId, kind: 'entrada', pedimento: sku, import_date: '2026-01-05', received_date: '2026-01-06', location: A, fx_rate: 20, freight_mxn: 50, lines: [{ sku: bulk, qty: 5, unit_cost: 2, content: 'no_aplica' }] };
  const register = values => as(operator, `SELECT inv_register_import(${json({ ...base, ...values })})`);
  assert.equal(register({}), importId);
  assert.equal(register({}), importId);
  assert.equal(run(`SELECT qty FROM inv_balances WHERE sku='${bulk}'`), '5');
  fails(() => register({ request_id: randomUUID() }), /ya están registrados/);
  fails(() => register({ request_id: randomUUID(), pedimento: 'x', fx_rate: 0 }), /tipo de cambio/);
  register({ request_id: randomUUID(), kind: 'historica' });
  assert.equal(run(`SELECT qty FROM inv_balances WHERE sku='${bulk}'`), '5');
  as(operator, `SELECT inv_update_import_costs('${importId}', ${json({ currency: 'USD', fx_rate: 21, lines: [{ sku: bulk, unit_cost: 3 }] })})`);
  assert.equal(run(`SELECT unit_cost FROM inv_import_lines WHERE import_id='${importId}'`), '3.0000');
  assert.notEqual(run(`SELECT count(*) FROM inv_audit WHERE user_id='${operator}' AND table_name='inv_imports' AND action='UPDATE'`), '0');
  reverse(operator, run(`SELECT id FROM inv_operations WHERE import_id='${importId}'`));
  assert.equal(run(`SELECT cancelled_at IS NOT NULL FROM inv_imports WHERE id='${importId}'`), 't');
  fails(() => as(operator, `UPDATE inv_items SET tracks_content=false WHERE sku='${sku}'`), /ya tiene movimientos/);

  // Complete coolers: the box and its set always travel together
  const box = `${sku}K`, set = `${sku}S`;
  run(`INSERT INTO inv_items(sku,description,tracks_content,kit) VALUES ('${box}','Orca',true,'${sku}'),('${set}','Set',false,'${sku}')`);
  const kitMove = (type, lines, extra = {}) => as(admin, `SELECT inv_register_movement(${json({ request_id: randomUUID(), date: '2026-01-10', client_name: 'Cliente', reason: 'prueba', type, ...extra,
    lines: lines.map(([code, content, qty, to_content]) => ({ sku: code, qty, location: A, condition: 'disponible', content, to_location: B, to_condition: 'disponible', to_content })) })})`);
  const together = /se mueve junto con su set/;
  kitMove('inventario_inicial', [[box, 'con_acumuladores', 3], [set, 'en_hielera', 3], [set, 'no_aplica', 2], [box, 'vacia', 1]]);
  fails(() => kitMove('venta', [[box, 'con_acumuladores', 1]]), together);
  fails(() => kitMove('venta', [[set, 'en_hielera', 1]]), together);
  fails(() => kitMove('transferencia', [[box, 'con_acumuladores', 2], [set, 'en_hielera', 1]]), together);
  fails(() => kitMove('ajuste_entrada', [[bulk, 'en_hielera', 1]]), /contenido/);
  fails(() => kitMove('ajuste_entrada', [[box, 'en_hielera', 1]]), /contenido/);
  const kitSale = kitMove('venta', [[box, 'con_acumuladores', 1], [set, 'en_hielera', 1]]);
  reverse(admin, kitSale);
  kitMove('cambio_estado', [[box, 'vacia', 1, 'con_acumuladores'], [set, 'no_aplica', 1, 'en_hielera']]);
  const kitRental = kitMove('renta_salida', [[box, 'con_acumuladores', 2], [set, 'en_hielera', 2]]);
  kitMove('renta_retorno', [[box, 'con_acumuladores', 1, 'vacia'], [set, 'en_hielera', 1, 'no_aplica']], { origin_op: kitRental });
  assert.deepEqual(run(`SELECT sku, location, content, qty FROM inv_balances WHERE sku IN ('${box}','${set}') AND qty > 0 ORDER BY sku, location, content`).split('\n').sort(), [
    `${box}|${A}|con_acumuladores|2`, `${box}|EN_RENTA|con_acumuladores|1`, `${box}|${B}|vacia|1`,
    `${set}|${A}|en_hielera|2`, `${set}|${A}|no_aplica|1`, `${set}|${B}|no_aplica|1`, `${set}|EN_RENTA|en_hielera|1`].sort());
  fails(() => as(operator, `UPDATE inv_items SET kit='otra' WHERE sku='${set}'`), /cambiar su medida/);

  // Balances always equal the ledger
  assert.equal(run(`SELECT count(*) FROM (SELECT sku,location,condition,content,sum(qty) q FROM inv_entries GROUP BY 1,2,3,4) e
    FULL JOIN inv_balances b USING (sku,location,condition,content) WHERE coalesce(e.q,0) <> coalesce(b.qty,0)`), '0');
});
