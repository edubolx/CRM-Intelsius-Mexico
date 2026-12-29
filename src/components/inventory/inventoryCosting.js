// Perpetual weighted-average cost in MXN. Money is integer cents so every report ties out exactly.
// A SKU with any unit of unknown cost reports null (pending) instead of a partial figure.

import { countPieces, groupKits } from './kits.js';

const round = value => Math.round(value + Number.EPSILON);
const addNullable = (a, b) => (a == null || b == null ? null : a + b);

export const EXTRA_COST_FIELDS = ['freight_mxn', 'igi_mxn', 'dta_mxn', 'prv_mxn', 'agent_mxn', 'other_mxn'];

/** Landed cost per line: merchandise at the pedimento rate plus prorated extras. IVA is excluded. */
export function landImport(item) {
  const lines = item.lines.map(line => ({
    ...line, merchandiseCents: round(line.qty * Number(line.unit_cost) * Number(item.fx_rate) * 100),
  }));
  const extrasCents = EXTRA_COST_FIELDS.reduce((sum, field) => sum + round(Number(item[field] || 0) * 100), 0);
  const merchandiseCents = lines.reduce((sum, line) => sum + line.merchandiseCents, 0);
  const weights = lines.map(line => (merchandiseCents > 0 ? line.merchandiseCents : line.qty));
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
  // Cumulative rounding: shares always add up to extrasCents.
  let weightSoFar = 0, given = 0;
  const landed = lines.map((line, index) => {
    weightSoFar += weights[index];
    const upTo = totalWeight ? round((extrasCents * weightSoFar) / totalWeight) : 0;
    const extraCents = upTo - given;
    given = upTo;
    return { ...line, extraCents, totalCents: line.merchandiseCents + extraCents };
  });
  return { lines: landed, merchandiseCents, extrasCents, totalCents: merchandiseCents + extrasCents };
}

const CATEGORY = {
  inventario_inicial: 'opening', importacion: 'imports', venta: 'sales',
  ajuste_entrada: 'adjustments', ajuste_salida: 'adjustments',
};
const categoryOf = (operation, byId) =>
  CATEGORY[operation.type === 'reverso' ? byId.get(operation.reverses_op)?.type : operation.type] || null;

/** Units owned do not change when goods only move, are rented or are lent. */
function ownedDeltas(operation) {
  const deltas = new Map();
  for (const entry of operation.entries) deltas.set(entry.sku, (deltas.get(entry.sku) || 0) + entry.qty);
  return [...deltas].filter(([, qty]) => qty !== 0);
}

/** Replays the ledger; returns one valued row per operation and SKU that changes owned units. */
export function valueLedger({ operations, imports }) {
  const ordered = [...operations].sort((a, b) => a.op_date.localeCompare(b.op_date) || a.id - b.id);
  const byId = new Map(ordered.map(operation => [operation.id, operation]));
  const landedImports = new Map(imports.map(item => [item.id, landImport(item)]));

  // Opening units take the average of the historical imports that explain them.
  const historical = new Map();
  for (const item of imports) {
    if (item.kind !== 'historica' || item.cancelled_at) continue;
    for (const line of landedImports.get(item.id).lines) {
      const total = historical.get(line.sku) || { qty: 0, cents: 0 };
      historical.set(line.sku, { qty: total.qty + line.qty, cents: total.cents + line.totalCents });
    }
  }

  const state = new Map(), valued = new Map(), rows = [];
  for (const operation of ordered) {
    for (const [sku, qty] of ownedDeltas(operation)) {
      const current = state.get(sku) || { qty: 0, cents: 0, lastUnit: null };
      const average = current.qty > 0 && current.cents != null ? current.cents / current.qty : current.lastUnit;
      const nextQty = current.qty + qty;
      let cents;
      if (operation.type === 'reverso') {
        const original = valued.get(`${operation.reverses_op}|${sku}`);
        cents = original == null ? null : -original;
      } else if (operation.type === 'importacion') {
        cents = landedImports.get(operation.import_id)?.lines.find(line => line.sku === sku)?.totalCents ?? null;
      } else if (operation.type === 'inventario_inicial') {
        const source = historical.get(sku);
        cents = source ? round((source.cents * qty) / source.qty) : null;
      } else {
        cents = current.qty > 0 && current.cents == null ? null : average == null ? null : round(average * qty);
      }
      let nextCents = addNullable(current.cents, cents);
      if (nextQty === 0) {
        // The last units leave with whatever value remains; nothing can stay behind.
        if (nextCents != null) cents = -current.cents;
        nextCents = 0;
      } else if (nextCents != null && nextCents < 0) {
        cents = -current.cents;
        nextCents = 0;
      }
      state.set(sku, { qty: nextQty, cents: nextCents, lastUnit: nextQty > 0 && nextCents != null ? nextCents / nextQty : average });
      valued.set(`${operation.id}|${sku}`, cents);
      rows.push({ operation, sku, qty, cents, category: categoryOf(operation, byId) });
    }
  }
  return { rows, historical, landedImports };
}

const BUCKETS = ['initial', 'opening', 'imports', 'sales', 'adjustments', 'final'];

/** Roll-forward for [from, to]: initial + opening + imports + sales + adjustments = final. */
export function buildReport({ items, operations, imports, locations }, from, to) {
  const ledger = valueLedger({ operations, imports });
  const known = new Map(items.map(item => [item.sku, item]));
  const bySku = new Map();
  const skuRow = sku => {
    if (!bySku.has(sku)) {
      const row = { sku, description: known.get(sku)?.description || '', openingUnits: 0 };
      for (const bucket of BUCKETS) row[bucket] = { qty: 0, cents: 0 };
      bySku.set(sku, row);
    }
    return bySku.get(sku);
  };
  for (const row of ledger.rows) {
    if (row.operation.op_date > to) continue;
    const target = skuRow(row.sku);
    const bucket = target[row.operation.op_date < from ? 'initial' : row.category];
    for (const total of [bucket, target.final]) {
      total.qty += row.qty;
      total.cents = addNullable(total.cents, row.cents);
      // Once every unit is gone, the next lot starts clean.
      if ((total === target.final || total === target.initial) && total.qty === 0) total.cents = 0;
    }
    if (row.category === 'opening') target.openingUnits += row.qty;
  }
  const rows = [...bySku.values()].filter(row => BUCKETS.some(bucket => row[bucket].qty !== 0))
    .sort((a, b) => a.sku.localeCompare(b.sku))
    .map(row => {
      const covered = ledger.historical.get(row.sku)?.qty || 0;
      return { ...row, unitCents: row.final.qty > 0 && row.final.cents != null ? row.final.cents / row.final.qty : null,
        partialCoverage: row.openingUnits > 0 && covered > 0 && covered < row.openingUnits ? { covered, opening: row.openingUnits } : null };
    });

  const totals = {};
  for (const bucket of BUCKETS) {
    totals[bucket] = rows.reduce((sum, row) => ({
      qty: sum.qty + row[bucket].qty, cents: sum.cents + (row[bucket].cents ?? 0),
      pendingQty: sum.pendingQty + (row[bucket].cents == null ? Math.abs(row[bucket].qty) : 0),
    }), { qty: 0, cents: 0, pendingQty: 0 });
  }

  const stock = groupKits(stockAsOf({ operations, locations }, to, new Map(rows.map(row => [row.sku, row]))), items);
  return {
    from, to, rows, totals, stock, pieces: countPieces(stock), landedImports: ledger.landedImports,
    sales: ledger.rows.filter(row => row.category === 'sales' && row.operation.op_date >= from && row.operation.op_date <= to),
    withClients: outstandingRentals({ operations, locations }, to),
    pendingSkus: rows.filter(row => BUCKETS.some(bucket => row[bucket].cents == null)).map(row => row.sku),
    valuedRows: ledger.rows,
  };
}

function stockAsOf({ operations, locations }, to, values) {
  const kinds = new Map(locations.map(location => [location.code, location]));
  const stock = new Map();
  for (const operation of operations) {
    if (operation.op_date > to) continue;
    for (const entry of operation.entries) {
      const key = [entry.sku, entry.location, entry.condition, entry.content].join('|');
      const row = stock.get(key) || { sku: entry.sku, location: entry.location, condition: entry.condition, content: entry.content, qty: 0 };
      row.qty += entry.qty;
      stock.set(key, row);
    }
  }
  const rows = [...stock.values()].filter(row => row.qty !== 0).sort((a, b) =>
    a.sku.localeCompare(b.sku) || a.location.localeCompare(b.location) || a.condition.localeCompare(b.condition) || a.content.localeCompare(b.content));
  // Split each SKU's exact value among its places without losing a cent.
  const progress = new Map();
  return rows.map(row => {
    const value = values.get(row.sku)?.final;
    let cents = null;
    if (value && value.cents != null && value.qty > 0) {
      const done = progress.get(row.sku) || { qty: 0, cents: 0 };
      const qty = done.qty + row.qty;
      const upTo = round((value.cents * qty) / value.qty);
      cents = upTo - done.cents;
      progress.set(row.sku, { qty, cents: upTo });
    }
    return { ...row, cents, locationName: kinds.get(row.location)?.name || row.location };
  });
}

/** Rentals and loans with units still held by the client. */
export function outstandingRentals({ operations, locations }, to = '9999-12-31') {
  const virtual = new Set(locations.filter(location => location.kind !== 'bodega').map(location => location.code));
  const byOrigin = new Map();
  for (const operation of operations) {
    if (operation.op_date > to) continue;
    const originId = operation.origin_op ?? operation.id;
    for (const entry of operation.entries) {
      if (!virtual.has(entry.location)) continue;
      const lines = byOrigin.get(originId) || new Map();
      const key = [entry.sku, entry.condition, entry.content].join('|');
      const line = lines.get(key) || { sku: entry.sku, condition: entry.condition, content: entry.content, qty: 0 };
      line.qty += entry.qty;
      lines.set(key, line);
      byOrigin.set(originId, lines);
    }
  }
  return operations.filter(operation => byOrigin.has(operation.id))
    .map(operation => ({ operation, lines: [...byOrigin.get(operation.id).values()].filter(line => line.qty > 0) }))
    .filter(rental => rental.lines.length > 0);
}
