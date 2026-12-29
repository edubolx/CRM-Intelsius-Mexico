import { addDays } from './inventoryLabels.js';

export const bucketKey = row => [row.sku, row.set || '', row.location, row.condition, row.content].join('|');
export const isReturn = type => type === 'renta_retorno' || type === 'prestamo_retorno';
export const isIncoming = type => type === 'inventario_inicial' || type === 'ajuste_entrada';
export const needsClient = type => type === 'venta' || type === 'renta_salida' || type === 'prestamo_salida';
export const needsReason = type => type === 'ajuste_entrada' || type === 'ajuste_salida' || type === 'cambio_estado';
export const defaultReturnDate = (type, date) => (type === 'prestamo_salida' && date ? addDays(date, 30) : '');

/** Filling an empty cooler takes a loose set of its size from the same place. */
export const needsLooseSet = (form, line, item) => form.type === 'cambio_estado' && Boolean(item?.tracks_content && item.kit) && line.content !== 'con_acumuladores' && line.to_content === 'con_acumuladores';
export const looseSets = (data, line, item) => {
  const kit = new Set(data.items.filter(row => !row.tracks_content && row.kit === item.kit).map(row => row.sku));
  return data.balances.filter(row => kit.has(row.sku) && row.content === 'no_aplica' && row.location === line.location && row.condition === line.condition);
};

/** Turns form state into the RPC payload, or throws the message the person should read. */
export function buildMovement(form, { items, companies = [], requestId }) {
  const bySku = new Map(items.map(item => [item.sku, item]));
  const lines = form.lines.filter(line => (isReturn(form.type) ? Number(line.qty) !== 0 : true)).flatMap((line, index) => {
    const fail = message => { throw new Error(`Renglón ${index + 1}: ${message}`); };
    const qty = Number(line.qty);
    if (!Number.isInteger(qty) || qty <= 0) fail('la cantidad debe ser un entero mayor a 0.');
    if (!line.sku) fail('selecciona un producto.');
    const noContent = !bySku.get(line.sku)?.tracks_content;
    const row = { sku: line.sku, qty, condition: line.condition, content: noContent ? 'no_aplica' : line.content };
    if (!row.content || row.content === 'no_aplica' && !noContent) fail('indica si trae acumuladores.');
    if (line.available != null && qty > line.available) fail(`solo hay ${line.available} de ${line.sku}.`);
    if (!isReturn(form.type)) {
      if (!line.location) fail('selecciona la bodega.');
      row.location = line.location;
    }
    if (form.type === 'transferencia' || isReturn(form.type)) {
      if (!line.to_location) fail('selecciona la bodega de destino.');
      if (line.to_location === line.location) fail('el destino debe ser otra bodega.');
      row.to_location = line.to_location;
    }
    if (form.type === 'cambio_estado' || isReturn(form.type)) {
      row.to_condition = line.to_condition || line.condition;
      row.to_content = noContent ? 'no_aplica' : line.to_content || row.content;
    }
    const item = bySku.get(line.sku);
    if (noContent || !item.kit) return row;
    // The set inside a full cooler moves with it, as its own line.
    const full = row.content === 'con_acumuladores', willBeFull = (row.to_content ?? row.content) === 'con_acumuladores';
    if (!full && !willBeFull) return row;
    if (!full && isReturn(form.type)) fail('registra el retorno sin acumuladores y después cambia su contenido.');
    const set = full ? line.set : line.to_set;
    if (!set) fail('selecciona el set de acumuladores que va en la hielera.');
    return [row, { ...row, sku: set, content: full ? 'en_hielera' : 'no_aplica', ...(row.to_content ? { to_content: willBeFull ? 'en_hielera' : 'no_aplica' } : {}) }];
  });
  if (!lines.length) throw new Error('Agrega al menos un producto.');
  if (needsClient(form.type) && !form.client_name.trim()) throw new Error('El cliente es obligatorio.');
  if (needsReason(form.type) && !form.reason.trim()) throw new Error('El motivo es obligatorio.');
  if (isReturn(form.type) && !form.origin_op) throw new Error('Selecciona la salida que se está devolviendo.');
  const clientName = needsClient(form.type) ? form.client_name.trim() : '';
  const company = companies.find(row => row.name.trim().toLowerCase() === clientName.toLowerCase());
  return {
    request_id: requestId, type: form.type, date: form.date, document: form.document, notes: form.notes, reason: form.reason,
    client_id: clientName && company ? company.id : null, client_name: company && clientName ? company.name : clientName,
    expected_return: form.expected_return || null, origin_op: isReturn(form.type) ? Number(form.origin_op) : null, lines,
  };
}
