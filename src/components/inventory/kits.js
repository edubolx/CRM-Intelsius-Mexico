// A cooler and the accumulator set inside it are two SKUs with their own cost, but one physical piece.
// Rows of a kit (same item.kit) pair up by location and condition: the database keeps the counts equal.

export const FORM_LABELS = Object.freeze({ completa: 'Hielera completa', vacia: 'Hielera vacía', por_confirmar: 'Hielera por confirmar', suelto: 'Set suelto', dentro: 'Set dentro de hielera', pieza: '' });
const BOX_FORM = { con_acumuladores: 'completa', vacia: 'vacia', por_confirmar: 'por_confirmar' };

/** Joins each full cooler with its set. Adds form and set; qty and cents keep the same totals. */
export function groupKits(rows, items) {
  const bySku = new Map(items.map(item => [item.sku, item]));
  const place = row => [bySku.get(row.sku)?.kit, row.location, row.condition].join('|');
  const inside = new Map();
  for (const row of rows) {
    if (row.content !== 'en_hielera') continue;
    inside.set(place(row), [...(inside.get(place(row)) || []), { row, left: row.qty, cents: row.cents }]);
  }
  // Takes part of a row's value; the last part takes the remainder, so no cent is lost.
  const share = (part, qty) => {
    if (part.cents == null) return part.cents;
    const cents = qty === part.left ? part.cents : Math.round((part.cents * qty) / part.left);
    part.cents -= cents;
    return cents;
  };
  const result = [];
  for (const row of rows) {
    if (row.content === 'en_hielera') continue;
    const item = bySku.get(row.sku);
    if (row.content === 'no_aplica') { result.push({ ...row, form: item?.kit ? 'suelto' : 'pieza', set: '' }); continue; }
    const form = BOX_FORM[row.content];
    const box = { left: row.qty, cents: row.cents };
    if (item?.kit && form === 'completa') {
      for (const set of inside.get(place(row)) || []) {
        const qty = Math.min(box.left, set.left);
        if (!qty) continue;
        const boxCents = share(box, qty), setCents = share(set, qty);
        box.left -= qty; set.left -= qty;
        result.push({ ...row, qty, cents: boxCents == null || setCents == null ? null : boxCents + setCents, form, set: set.row.sku });
      }
    }
    if (box.left) result.push({ ...row, qty: box.left, cents: box.cents, form, set: '' });
  }
  // Only possible while data is being corrected; never hide units.
  for (const sets of inside.values()) for (const set of sets) if (set.left) result.push({ ...set.row, qty: set.left, cents: set.cents, form: 'dentro', set: '' });
  return result;
}

export const countPieces = grouped => grouped.reduce((sum, row) => sum + row.qty, 0);
export const describePiece = (row, bySku) => `${bySku.get(row.sku)?.description || row.sku}${row.set ? ` con ${(bySku.get(row.set)?.description || row.set).replace(/^A/, 'a')}` : ''}`;
