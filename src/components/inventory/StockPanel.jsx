import { useMemo, useState } from 'react';
import { outstandingRentals } from './inventoryCosting.js';
import { CONDITION_LABELS, CONTENT_LABELS, formatDate, formatQty, todayInMexico } from './inventoryLabels.js';

export default function StockPanel({ data }) {
  const [search, setSearch] = useState('');
  const [location, setLocation] = useState('');
  const items = useMemo(() => new Map(data.items.map(item => [item.sku, item])), [data.items]);
  const names = new Map(data.locations.map(row => [row.code, row.name]));
  const byLocation = data.locations.map(row => ({ ...row, qty: data.balances.filter(balance => balance.location === row.code).reduce((sum, balance) => sum + balance.qty, 0) }))
    .filter(row => row.active || row.qty > 0);
  const needle = search.trim().toLowerCase();
  const rows = data.balances.filter(row => {
    const item = items.get(row.sku);
    return (!location || row.location === location)
      && (!needle || [row.sku, item?.description, ...(item?.aliases || [])].join(' ').toLowerCase().includes(needle));
  });
  const total = rows.reduce((sum, row) => sum + row.qty, 0);
  const rentals = outstandingRentals(data);
  const today = todayInMexico();

  return <>
    <div className="inventory-cards" role="group" aria-label="Filtrar por ubicación">
      {[{ code: '', name: 'Todo el inventario', qty: data.balances.reduce((sum, row) => sum + row.qty, 0) }, ...byLocation].map(row =>
        <button key={row.code} type="button" aria-pressed={location === row.code} onClick={() => setLocation(row.code)}>
          <span>{row.name}</span><strong>{formatQty(row.qty)}</strong>
        </button>)}
    </div>
    <div className="inventory-toolbar">
      <label>Buscar producto<input type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="SKU, descripción o código de bodega" /></label>
      <span className="inventory-muted">{formatQty(total)} unidades</span>
    </div>
    <div className="inventory-table"><table>
      <thead><tr><th>SKU</th><th>Descripción</th><th>Ubicación</th><th>Estado</th><th>Contenido</th><th className="num">Unidades</th></tr></thead>
      <tbody>
        {rows.map(row => <tr key={[row.sku, row.location, row.condition, row.content].join('|')}>
          <td className="sku">{row.sku}</td><td>{items.get(row.sku)?.description}</td><td>{names.get(row.location)}</td>
          <td><span className={`inventory-tag ${row.condition}`}>{CONDITION_LABELS[row.condition]}</span></td>
          <td>{row.content === 'no_aplica' ? '' : <span className={`inventory-tag ${row.content}`}>{CONTENT_LABELS[row.content]}</span>}</td>
          <td className="num">{formatQty(row.qty)}</td>
        </tr>)}
        {!rows.length && <tr><td colSpan="6" className="inventory-muted">No hay existencias con ese filtro.</td></tr>}
      </tbody>
    </table></div>
    {rentals.length > 0 && <>
      <h2>Con clientes</h2>
      <div className="inventory-table"><table>
        <thead><tr><th>Folio</th><th>Cliente</th><th>Tipo</th><th>Salida</th><th>Retorno esperado</th><th>Productos pendientes</th></tr></thead>
        <tbody>{rentals.map(({ operation, lines }) => <tr key={operation.id}>
          <td>{operation.id}</td><td>{operation.client_name}</td><td>{operation.type === 'renta_salida' ? 'Renta' : 'Préstamo'}</td><td>{formatDate(operation.op_date)}</td>
          <td className={operation.expected_return && operation.expected_return < today ? 'overdue' : ''}>{formatDate(operation.expected_return)}{operation.expected_return && operation.expected_return < today ? ' (vencido)' : ''}</td>
          <td>{lines.map(line => `${line.qty} × ${line.sku}`).join(', ')}</td>
        </tr>)}</tbody>
      </table></div>
    </>}
  </>;
}
