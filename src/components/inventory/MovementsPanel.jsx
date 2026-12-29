import { useMemo, useState } from 'react';
import MovementForm from './MovementForm.jsx';
import { CONDITION_LABELS, CONTENT_LABELS, MOVEMENT_LABELS, formatDate, formatQty, todayInMexico } from './inventoryLabels.js';

export default function MovementsPanel({ data, member, canWrite, repository, reload, companies }) {
  const [adding, setAdding] = useState(false);
  const [cancelling, setCancelling] = useState(null);
  const [filters, setFilters] = useState({ search: '', type: '', from: '', to: '' });
  const names = useMemo(() => new Map(data.locations.map(row => [row.code, row.name])), [data.locations]);
  const reversed = new Set(data.operations.map(operation => operation.reverses_op).filter(Boolean));
  const set = key => event => setFilters(previous => ({ ...previous, [key]: event.target.value }));
  const needle = filters.search.trim().toLowerCase();
  const rows = data.operations.filter(operation =>
    (!filters.type || operation.type === filters.type) && (!filters.from || operation.op_date >= filters.from) && (!filters.to || operation.op_date <= filters.to)
    && (!needle || [operation.id, operation.client_name, operation.document, operation.reason, operation.notes, ...operation.entries.flatMap(entry => [entry.sku, entry.note])].join(' ').toLowerCase().includes(needle)))
    .sort((a, b) => b.op_date.localeCompare(a.op_date) || b.id - a.id);

  return <>
    {canWrite && !adding && <div className="inventory-toolbar"><button type="button" className="inventory-primary" onClick={() => setAdding(true)}>Registrar movimiento</button></div>}
    {adding && <MovementForm data={data} member={member} repository={repository} companies={companies} onClose={() => setAdding(false)} onSaved={async () => { await reload(); setAdding(false); }} />}
    <div className="inventory-toolbar">
      <label>Buscar<input type="search" value={filters.search} onChange={set('search')} placeholder="SKU, cliente, factura o folio" /></label>
      <label>Movimiento<select value={filters.type} onChange={set('type')}><option value="">Todos</option>{Object.entries(MOVEMENT_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
      <label>Desde<input type="date" value={filters.from} onChange={set('from')} /></label>
      <label>Hasta<input type="date" value={filters.to} onChange={set('to')} /></label>
    </div>
    <div className="inventory-table"><table>
      <thead><tr><th>Folio</th><th>Fecha</th><th>Movimiento</th><th>Cliente y documento</th><th>Detalle</th><th>Registró</th><th></th></tr></thead>
      <tbody>
        {rows.map(operation => <tr key={operation.id} className={reversed.has(operation.id) ? 'cancelled' : ''}>
          <td>{operation.id}</td><td>{formatDate(operation.op_date)}</td>
          <td>{MOVEMENT_LABELS[operation.type]}{operation.reverses_op ? ` del folio ${operation.reverses_op}` : ''}{reversed.has(operation.id) && <span className="inventory-tag danado">Cancelado</span>}</td>
          <td>{operation.client_name}{operation.document && <div className="inventory-muted">{operation.document}</div>}</td>
          <td><details><summary>{summarise(operation)}</summary><ul>{operation.entries.map(entry => <li key={entry.id}>
            <b>{entry.qty > 0 ? '+' : ''}{formatQty(entry.qty)}</b> {entry.sku} · {names.get(entry.location)} · {CONDITION_LABELS[entry.condition]}{entry.content !== 'no_aplica' && ` · ${CONTENT_LABELS[entry.content]}`}{entry.note && <span className="inventory-muted"> · {entry.note}</span>}
          </li>)}</ul></details>{operation.reason && <div className="inventory-muted">Motivo: {operation.reason}</div>}{operation.notes && <div className="inventory-muted">{operation.notes}</div>}</td>
          <td>{operation.created_by_name}</td>
          <td>{canWrite && operation.type !== 'reverso' && !reversed.has(operation.id) && (operation.type !== 'inventario_inicial' || member.role === 'admin')
            && <button type="button" onClick={() => setCancelling({ operation, requestId: crypto.randomUUID() })}>Cancelar</button>}</td>
        </tr>)}
        {!rows.length && <tr><td colSpan="7" className="inventory-muted">No hay movimientos con ese filtro.</td></tr>}
      </tbody>
    </table></div>
    {cancelling && <CancelDialog {...cancelling} repository={repository} onClose={() => setCancelling(null)} onDone={async () => { await reload(); setCancelling(null); }} />}
  </>;
}

function summarise(operation) {
  // Moves write two entries per line; count the units that arrived (or left, when nothing arrives).
  const incoming = operation.entries.filter(entry => entry.qty > 0);
  const moved = incoming.length ? incoming : operation.entries;
  // A set inside a cooler is part of that piece.
  const pieces = moved.filter(entry => entry.content !== 'en_hielera');
  const shown = pieces.length ? pieces : moved;
  const units = shown.reduce((sum, entry) => sum + Math.abs(entry.qty), 0);
  const skus = [...new Set(shown.map(entry => entry.sku))];
  return `${formatQty(units)} ${units === 1 ? 'unidad' : 'unidades'} de ${skus.length === 1 ? skus[0] : `${skus.length} productos`}`;
}

function CancelDialog({ operation, requestId, repository, onClose, onDone }) {
  const [reason, setReason] = useState('');
  const [date, setDate] = useState(todayInMexico());
  const [state, setState] = useState({ busy: false, error: '' });
  const submit = async event => {
    event.preventDefault();
    setState({ busy: true, error: '' });
    try { await repository.reverse({ requestId, opId: operation.id, date, reason }); await onDone(); } catch (error) { setState({ busy: false, error: error.message }); }
  };
  return <div className="inventory-overlay"><form className="inventory-dialog" role="dialog" aria-modal="true" aria-labelledby="inventory-cancel" onSubmit={submit}>
    <h2 id="inventory-cancel">Cancelar folio {operation.id}</h2>
    <p>{MOVEMENT_LABELS[operation.type]}: {summarise(operation)}. Se registrará un movimiento contrario; el original se conserva en el historial.</p>
    <label>Fecha de la cancelación<input type="date" required min={operation.op_date} max={todayInMexico()} value={date} onChange={event => setDate(event.target.value)} /></label>
    <label>Motivo<input required autoFocus value={reason} onChange={event => setReason(event.target.value)} /></label>
    {state.error && <p role="alert" className="inventory-error">{state.error}</p>}
    <div className="inventory-actions"><button type="button" onClick={onClose} disabled={state.busy}>Volver</button><button className="inventory-primary" disabled={state.busy}>{state.busy ? 'Cancelando…' : 'Cancelar movimiento'}</button></div>
  </form></div>;
}
