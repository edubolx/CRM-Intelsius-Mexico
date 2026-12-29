// Runs both access migrations against a disposable PostgreSQL. See inventory-migration.test.mjs for the setup.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

const close = readFileSync(new URL('../migrations/2026-12-29_crm_close_tables.sql', import.meta.url), 'utf8');
const signIn = readFileSync(new URL('../migrations/2026-12-29_crm_sign_in.sql', import.meta.url), 'utf8');
const schema = readFileSync(new URL('../supabase_schema.sql', import.meta.url), 'utf8');

test('every CRM table is closed, and no real email is published', () => {
  const tables = [...schema.matchAll(/create table if not exists (?:public\.)?(\w+)/gi)].map(match => match[1]);
  assert.ok(tables.length >= 13);
  for (const table of tables) assert.match(close, new RegExp(`'${table}'`), table);
  assert.doesNotMatch(signIn + close, /[\w.]+@[\w-]+\.\w+/);
});

const psql = process.env.INVENTORY_TEST_PSQL?.split(' ');
const run = script => execFileSync(psql[0], [...psql.slice(1), '-v', 'ON_ERROR_STOP=1', '-qtA'], { input: script, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
const fails = (action, pattern) => assert.throws(action, error => { assert.match(error.stderr, pattern); return true; });

test('only signed-in members reach the CRM tables', { skip: !psql && 'INVENTORY_TEST_PSQL is not set' }, () => {
  const tag = `t${Date.now()}`;
  const ids = { admin: randomUUID(), operador: randomUUID(), contador: randomUUID(), nadie: randomUUID(), sinconfirmar: randomUUID() };
  const as = (user, statement) => run(`BEGIN; SET LOCAL ROLE ${user ? 'authenticated' : 'anon'};
    SET LOCAL request.jwt.claims = '${JSON.stringify({ sub: user ? ids[user] : '' })}'; ${statement}; COMMIT;`);
  // Everything happens in tables of a throwaway database; members of earlier runs would hide the lock-out check.
  run('TRUNCATE crm_members');
  run(`INSERT INTO auth.users(id,email,email_confirmed_at) VALUES ${Object.entries(ids).map(([name, id]) => `('${id}','${name.toUpperCase()}@${tag}.mx',${name === 'sinconfirmar' ? 'NULL' : 'now()'})`).join(',')};
    INSERT INTO crm_members(email,name,role) VALUES ('admin@${tag}.mx','Admin','admin'),('operador@${tag}.mx','Op','operador'),('contador@${tag}.mx','Conta','contador'),('sinconfirmar@${tag}.mx','X','admin');`);
  assert.deepEqual(JSON.parse(as('admin', 'SELECT crm_me()')), { name: 'Admin', role: 'admin' });
  assert.equal(as('nadie', 'SELECT crm_me()'), '');
  assert.equal(as('sinconfirmar', 'SELECT crm_me()'), '');
  fails(() => as(null, 'SELECT crm_me()'), /permission denied/);

  fails(() => run(close), /Ningún administrador ha iniciado sesión/);
  run(`UPDATE auth.users SET last_sign_in_at = now() WHERE id = '${ids.admin}'`);
  run(close); run(close);

  run(`INSERT INTO companies(id,name) VALUES ('${tag}','Empresa')`);
  const tables = run("SELECT string_agg(c.relname, ',') FROM pg_class c WHERE relnamespace='public'::regnamespace AND relkind='r' AND relname NOT LIKE 'inv\\_%' AND relname <> 'crm_members'").split(',');
  assert.ok(tables.length >= 13);
  for (const table of tables) {
    fails(() => as(null, `SELECT * FROM ${table}`), /permission denied/);
    fails(() => as(null, `DELETE FROM ${table}`), /permission denied/);
    for (const outsider of ['nadie', 'contador', 'sinconfirmar']) assert.equal(as(outsider, `SELECT count(*) FROM ${table}`), '0', `${outsider} ${table}`);
    as('operador', `SELECT * FROM ${table}`);
  }
  for (const member of ['admin', 'operador']) assert.equal(as(member, `UPDATE companies SET notes='x' WHERE id='${tag}' RETURNING id`), tag);
  assert.equal(as('nadie', `UPDATE companies SET notes='y' WHERE id='${tag}' RETURNING id`), '');
  fails(() => as('nadie', `INSERT INTO companies(id,name) VALUES ('${tag}2','x')`), /row-level security/);
  fails(() => as('operador', 'SELECT * FROM crm_members'), /permission denied/);
  fails(() => as('operador', `UPDATE crm_members SET role='admin'`), /permission denied/);
  as('operador', `INSERT INTO special_tasks(id,title) VALUES ('${tag}','Tarea'); INSERT INTO special_task_subtasks(id,parent_task_id,title) VALUES ('${tag}','${tag}','Sub')`);
  assert.equal(as('operador', `DELETE FROM companies WHERE id='${tag}' RETURNING id`), tag);

  // Leaving the list closes the door at once
  run(`DELETE FROM crm_members WHERE email='operador@${tag}.mx'`);
  assert.equal(as('operador', 'SELECT count(*) FROM special_tasks'), '0');
});
