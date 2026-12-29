import { FORM_LABELS, describePiece, groupKits } from './kits.js';
import { CONDITION_LABELS, CONTENT_LABELS, IMPORT_COSTS, MOVEMENT_LABELS, formatDate } from './inventoryLabels.js';

const MONEY = '#,##0.00', QTY = '#,##0', UNIT = '#,##0.0000', RATE = '0.0000';
const head = labels => labels.map(value => ({ value, fontWeight: 'bold', backgroundColor: '#003E7E', textColor: '#FFFFFF', wrap: true, alignVertical: 'center' }));
const text = value => ({ value: value == null ? '' : String(value), type: String });
const qty = value => ({ value, type: Number, format: QTY });
const number = (value, format) => (value == null ? { value: 'Pendiente', type: String, textColor: '#B45309' } : { value, type: Number, format });
const money = cents => number(cents == null ? null : cents / 100, MONEY);
const date = iso => (iso ? { value: new Date(`${iso.slice(0, 10)}T00:00:00Z`), type: Date, format: 'dd/mm/yyyy' } : text(''));
const bold = cell => ({ ...cell, fontWeight: 'bold', topBorderStyle: 'thin' });
const widths = values => values.map(width => ({ width }));
const PERIOD_COLUMNS = [['initial', 'Saldo inicial'], ['opening', 'Carga inicial'], ['imports', 'Importaciones'], ['sales', 'Costo de ventas'], ['adjustments', 'Ajustes'], ['final', 'Saldo final']];

/** Sheets for write-excel-file. Pure data, so the figures can be tested without a browser. */
export function buildAccountingSheets(data, report, { generatedAt, generatedBy }) {
  const items = new Map(data.items.map(item => [item.sku, item]));
  const locations = new Map(data.locations.map(location => [location.code, location.name]));
  const describe = sku => items.get(sku)?.description || '';
  const { totals } = report;
  const inPeriod = iso => iso >= report.from && iso <= report.to;

  const summary = [
    [{ value: 'DGP Intelsius México: reporte de inventario', fontWeight: 'bold', fontSize: 14 }], [],
    [text('Periodo'), text(`${formatDate(report.from)} al ${formatDate(report.to)}`)],
    [text('Generado'), text(`${generatedAt} por ${generatedBy}`)],
    [text('Moneda'), text('Pesos mexicanos (MXN), sin IVA')],
    [text('Método de costeo'), text('Costo promedio ponderado')], [],
    head(['Concepto', 'Unidades', 'Valor MXN', 'Unidades sin costo']),
    ...PERIOD_COLUMNS.map(([key, label]) => {
      const row = [text(label), qty(totals[key].qty), money(totals[key].cents), qty(totals[key].pendingQty)];
      return key === 'final' ? row.map(bold) : row;
    }),
    [text('Piezas físicas al cierre'), qty(report.pieces), text(''), text('')], [],
    [{ value: 'Notas', fontWeight: 'bold' }],
    ...reportNotes(report).map(note => [{ ...text(note), columnSpan: 4, wrap: true, height: 32, alignVertical: 'top' }, null, null, null]),
  ];

  const valuation = [
    head(['SKU', 'Descripción', 'Unidad', ...PERIOD_COLUMNS.flatMap(([, label]) => [`${label} (unidades)`, `${label} (MXN)`]), 'Costo unitario final']),
    ...report.rows.map(row => [text(row.sku), text(row.description), text(items.get(row.sku)?.unit),
      ...PERIOD_COLUMNS.flatMap(([key]) => [qty(row[key].qty), money(row[key].cents)]),
      row.final.qty === 0 ? text('') : number(row.unitCents == null ? null : row.unitCents / 100, UNIT)]),
    [text('Total con costo'), text(''), text(''), ...PERIOD_COLUMNS.flatMap(([key]) => [qty(totals[key].qty), money(totals[key].cents)]), text('')].map(bold),
  ];

  const stock = [
    head(['SKU', 'Descripción', 'Set incluido', 'Tipo', 'Ubicación', 'Estado', 'Piezas', 'Valor MXN']),
    ...report.stock.map(row => [text(row.sku), text(describePiece(row, items)), text(row.set), text(FORM_LABELS[row.form]), text(row.locationName), text(CONDITION_LABELS[row.condition]), qty(row.qty), money(row.cents)]),
  ];

  const values = new Map(report.valuedRows.map(row => [`${row.operation.id}|${row.sku}`, row]));
  const movements = [head(['Folio', 'Fecha', 'Movimiento', 'Documento', 'Cliente', 'SKU', 'Descripción', 'Ubicación', 'Estado', 'Contenido', 'Unidades', 'Efecto en valor MXN', 'Motivo', 'Folio relacionado', 'Notas', 'Registró'])];
  for (const operation of [...data.operations].filter(op => inPeriod(op.op_date)).sort((a, b) => a.op_date.localeCompare(b.op_date) || a.id - b.id)) {
    const shown = new Set();
    for (const entry of operation.entries) {
      // Value belongs to the operation and SKU; show it once, zero for moves that do not change it.
      const valued = values.get(`${operation.id}|${entry.sku}`);
      const cell = shown.has(entry.sku) ? text('') : money(valued ? valued.cents : 0);
      shown.add(entry.sku);
      movements.push([qty(operation.id), date(operation.op_date), text(MOVEMENT_LABELS[operation.type]), text(operation.document), text(operation.client_name),
        text(entry.sku), text(describe(entry.sku)), text(locations.get(entry.location)), text(CONDITION_LABELS[entry.condition]), text(CONTENT_LABELS[entry.content]),
        qty(entry.qty), cell, text(operation.reason), text(operation.reverses_op ?? operation.origin_op), text([operation.notes, entry.note].filter(Boolean).join(' · ')), text(operation.created_by_name)]);
    }
  }

  const imports = [head(['Pedimento', 'Fecha', 'Uso', 'Proveedor', 'Factura', 'Moneda', 'Tipo de cambio', 'SKU', 'Unidades', 'Costo unitario factura', 'Mercancía MXN', 'Gastos prorrateados MXN', 'Costo total MXN', 'Costo unitario MXN',
    ...IMPORT_COSTS.map(([, label]) => `${label} (total pedimento)`), 'IVA pagado (no es costo)'])];
  for (const item of data.imports.filter(row => !row.cancelled_at && row.import_date <= report.to)) {
    const landed = report.landedImports.get(item.id);
    landed.lines.forEach((line, index) => imports.push([text(item.pedimento), date(item.import_date), text(item.kind === 'historica' ? 'Costo del inventario inicial' : 'Entrada nueva'), text(item.supplier), text(item.invoice), text(item.currency),
      number(Number(item.fx_rate), RATE), text(line.sku), qty(line.qty), number(Number(line.unit_cost), UNIT), money(line.merchandiseCents), money(line.extraCents), money(line.totalCents), number(line.totalCents / line.qty / 100, UNIT),
      ...[...IMPORT_COSTS.map(([field]) => field), 'iva_mxn'].map(field => (index === 0 ? number(Number(item[field]), MONEY) : text('')))]));
  }

  const sales = [
    head(['Folio', 'Fecha', 'Cliente', 'Factura', 'SKU', 'Descripción', 'Unidades', 'Costo de venta MXN', 'Tipo']),
    ...report.sales.map(row => [qty(row.operation.id), date(row.operation.op_date), text(row.operation.client_name), text(row.operation.document), text(row.sku), text(describe(row.sku)),
      qty(-row.qty), money(row.cents == null ? null : -row.cents), text(row.operation.type === 'reverso' ? 'Cancelación' : 'Venta')]),
  ];

  const clients = [
    head(['Folio', 'Salida', 'Tipo', 'Cliente', 'Documento', 'Retorno esperado', 'SKU', 'Set incluido', 'Descripción', 'Piezas pendientes']),
    ...report.withClients.flatMap(({ operation, lines }) => groupKits(lines, data.items).map(line => [qty(operation.id), date(operation.op_date), text(operation.type === 'renta_salida' ? 'Renta' : 'Préstamo'), text(operation.client_name), text(operation.document),
      date(operation.expected_return), text(line.sku), text(line.set), text(describePiece(line, items)), qty(line.qty)])),
  ];

  const sheet = (name, data_, columns) => ({ sheet: name, data: data_, columns: widths(columns), stickyRowsCount: 1, orientation: 'landscape' });
  return [
    { sheet: 'Resumen', data: summary, columns: widths([30, 34, 20, 20]) },
    sheet('Valuación', valuation, [22, 36, 12, ...Array(13).fill(16)]),
    sheet('Existencias', stock, [22, 60, 20, 22, 26, 14, 12, 16]),
    sheet('Movimientos', movements, [8, 12, 28, 20, 26, 22, 34, 24, 14, 20, 11, 18, 30, 12, 44, 18]),
    sheet('Importaciones', imports, [20, 12, 26, 24, 18, 9, 12, 22, 11, 16, 16, 16, 16, 16, ...Array(7).fill(16)]),
    sheet('Costo de ventas', sales, [8, 12, 30, 20, 22, 36, 11, 18, 14]),
    sheet('Con clientes', clients, [8, 12, 12, 30, 20, 16, 22, 20, 60, 12]),
  ];
}

export function reportNotes(report) {
  const notes = [
    'El costo incluye mercancía al tipo de cambio capturado, flete y seguro, IGI, DTA, PRV, agente aduanal y otros gastos, prorrateados por valor. No incluye IVA.',
    'La mercancía en renta o préstamo sigue siendo propiedad de la empresa y se incluye en el saldo final.',
  ];
  const inside = report.totals.final.qty - report.pieces;
  if (inside > 0) notes.push(`La hielera y el set que lleva adentro tienen cada uno su costo. Por eso Resumen y Valuación suman ${report.totals.final.qty} unidades, y Existencias ${report.pieces} piezas físicas: ${inside} sets van dentro de una hielera. El valor es el mismo.`);
  if (report.pendingSkus.length) notes.unshift(`REPORTE INCOMPLETO: faltan costos de ${report.pendingSkus.join(', ')}. Los totales en pesos no incluyen esos productos.`);
  for (const row of report.rows) {
    if (row.partialCoverage) notes.push(`${row.sku}: los pedimentos históricos cubren ${row.partialCoverage.covered} de las ${row.partialCoverage.opening} unidades del inventario inicial; el resto usa el mismo promedio.`);
  }
  return notes;
}

export async function downloadAccountingWorkbook(data, report, meta) {
  const { default: writeExcelFile } = await import('write-excel-file/browser');
  await writeExcelFile(buildAccountingSheets(data, report, meta)).toFile(`Inventario Intelsius ${report.from} a ${report.to}.xlsx`);
}
