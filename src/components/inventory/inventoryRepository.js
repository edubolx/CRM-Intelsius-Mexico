import { createClient } from '@supabase/supabase-js';

// Own client and session: signing in here never changes how the rest of the CRM connects.
export function createInventoryClient(url, key) {
  return url && key ? createClient(url, key, { auth: { storageKey: 'intelsius-inventario-auth' } }) : null;
}

const PAGE = 1000;

export function createInventoryRepository(client) {
  const unwrap = ({ data, error }) => {
    if (error) throw new Error(error.message || 'No se pudo completar la operación.');
    return data;
  };
  async function all(table, ...order) {
    const rows = [];
    for (;;) {
      let query = client.from(table).select('*');
      for (const column of order) query = query.order(column);
      const page = unwrap(await query.range(rows.length, rows.length + PAGE - 1));
      rows.push(...page);
      if (page.length < PAGE) return rows;
    }
  }
  return {
    async member(userId) {
      return unwrap(await client.from('inv_members').select('name,role').eq('user_id', userId).maybeSingle());
    },
    async load() {
      // Entries first: an operation saved meanwhile shows up without lines and is dropped below.
      const entries = await all('inv_entries', 'id');
      const lines = await all('inv_import_lines', 'import_id', 'sku');
      const [items, locations, imports, operations, balances] = await Promise.all([
        all('inv_items', 'sku'), all('inv_locations', 'code'), all('inv_imports', 'import_date', 'id'),
        all('inv_operations', 'id'), all('inv_balances', 'sku', 'location', 'condition', 'content'),
      ]);
      const group = (rows, key) => {
        const map = new Map();
        for (const row of rows) map.set(row[key], [...(map.get(row[key]) || []), row]);
        return map;
      };
      const entriesByOp = group(entries, 'op_id'), linesByImport = group(lines, 'import_id');
      return {
        items, locations, balances: balances.filter(balance => balance.qty > 0),
        imports: imports.filter(item => linesByImport.has(item.id)).map(item => ({ ...item, lines: linesByImport.get(item.id) })),
        operations: operations.filter(operation => entriesByOp.has(operation.id)).map(operation => ({ ...operation, entries: entriesByOp.get(operation.id) })),
      };
    },
    async registerMovement(payload) { return unwrap(await client.rpc('inv_register_movement', { payload })); },
    async registerImport(payload) { return unwrap(await client.rpc('inv_register_import', { payload })); },
    async updateImportCosts(id, payload) { return unwrap(await client.rpc('inv_update_import_costs', { p_id: id, payload })); },
    async cancelHistoricalImport(id) { return unwrap(await client.rpc('inv_cancel_historical_import', { p_id: id })); },
    async reverse({ requestId, opId, date, reason }) {
      return unwrap(await client.rpc('inv_reverse_operation', { p_request: requestId, p_op: opId, p_date: date, p_reason: reason }));
    },
    async saveItem(item, isNew) {
      const row = {
        sku: item.sku.trim().toUpperCase(), description: item.description.trim(), family: item.family.trim(), unit: item.unit.trim() || 'pieza',
        tracks_content: item.tracks_content, active: item.active, aliases: item.aliases,
      };
      const table = client.from('inv_items');
      const saved = unwrap(await (isNew ? table.insert(row) : table.update(row).eq('sku', row.sku)).select('sku'));
      if (!saved?.length) throw new Error('No se guardó el producto. Revisa tus permisos.');
    },
  };
}
