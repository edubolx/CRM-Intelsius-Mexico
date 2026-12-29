import { useMemo, useState } from 'react';
import { landImport } from './inventoryCosting.js';
import { CONTENT_CHOICES, CONTENT_LABELS, IMPORT_COSTS, formatCents, formatDate, formatQty, todayInMexico } from './inventoryLabels.js';

export default function ImportsPanel({ data, canWrite, repository, reload }) {
  const [editing, setEditing] = useState(null);
  const [cancelling, setCancelling] = useState(null);
  const [error, setError] = useState('');
  const rows = useMemo(() => [...data.imports].reverse().map(item => ({ item, landed: landImport(item) })), [data.imports]);
  const cancelHistorical = async id => {
    setError('');
    try { await repository.cancelHistoricalImport(id); await reload(); setCancelling(null); } catch (failure) { setError(failure.message); }
  };
  return <>
    {canWrite && !editing && <div className="inventory-toolbar"><button type="button" className="inventory-primary" onClick={() => setEditing({})}>Registrar importación</button></div>}
    {editing && <ImportForm key={editing.id || 'new'} initial={editing.id ? editing : null} data={data} repository={repository} onClose={() => setEditing(null)} onSaved={async () => { await reload(); setEditing(null); }} />}
    {error && <p role="alert" className="inventory-error">{error}</p>}
    {!rows.length && <div className="inventory-empty"><h2>Aún no hay importaciones</h2><p>Registra cada pedimento con su factura y gastos para calcular el costo de tu inventario.</p></div>}
    {rows.map(({ item, landed }) => <article key={item.id} className={`inventory-import ${item.cancelled_at ? 'cancelled' : ''}`}>
      <header><div><h2>Pedimento {item.pedimento}</h2><p className="inventory-muted">{[formatDate(item.import_date), item.supplier, item.invoice && `Factura ${item.invoice}`, item.kind === 'historica' ? 'Costo del inventario inicial' : 'Entrada nueva', item.cancelled_at && 'Cancelada'].filter(Boolean).join(' · ')}</p></div><strong>{formatCents(landed.totalCents)}</strong></header>
      <div className="inventory-table"><table>
        <thead><tr><th>SKU</th><th className="num">Unidades</th><th className="num">Costo factura ({item.currency})</th><th className="num">Mercancía</th><th className="num">Gastos</th><th className="num">Costo unitario MXN</th></tr></thead>
        <tbody>{landed.lines.map(line => <tr key={line.sku}><td className="sku">{line.sku}</td><td className="num">{formatQty(line.qty)}</td><td className="num">{Number(line.unit_cost).toFixed(2)}</td><td className="num">{formatCents(line.merchandiseCents)}</td><td className="num">{formatCents(line.extraCents)}</td><td className="num">{formatCents(line.totalCents / line.qty)}</td></tr>)}</tbody>
      </table></div>
      {canWrite && !item.cancelled_at && <div className="inventory-actions">
        <button type="button" onClick={() => setEditing(item)}>Editar costos</button>
        {item.kind === 'historica' && (cancelling === item.id
          ? <><span>¿Dejar de usar estos costos?</span><button type="button" onClick={() => setCancelling(null)}>No</button><button type="button" onClick={() => cancelHistorical(item.id)}>Sí, cancelar</button></>
          : <button type="button" onClick={() => setCancelling(item.id)}>Cancelar importación</button>)}
      </div>}
    </article>)}
  </>;
}

const newLine = () => ({ key: crypto.randomUUID(), sku: '', qty: '', unit_cost: '', content: '' });

function ImportForm({ initial, data, repository, onClose, onSaved }) {
  const [requestId] = useState(() => crypto.randomUUID());
  const [form, setForm] = useState(() => initial
    ? { ...initial, lines: initial.lines.map(line => ({ ...line, key: line.sku })) }
    : { kind: 'historica', pedimento: '', import_date: '', received_date: todayInMexico(), location: '', supplier: '', invoice: '', currency: 'USD', fx_rate: '', iva_mxn: '', notes: '', ...Object.fromEntries(IMPORT_COSTS.map(([field]) => [field, ''])), lines: [newLine()] });
  const [state, setState] = useState({ busy: false, error: '' });
  const items = new Map(data.items.map(item => [item.sku, item]));
  const patch = values => setForm(previous => ({ ...previous, ...values }));
  const field = key => ({ value: form[key], onChange: event => patch({ [key]: event.target.value }) });
  const patchLine = (key, values) => patch({ lines: form.lines.map(line => (line.key === key ? { ...line, ...values } : line)) });
  const preview = form.fx_rate > 0 && form.lines.every(line => line.qty > 0 && line.unit_cost !== '')
    ? landImport({ ...form, lines: form.lines.map(line => ({ ...line, qty: Number(line.qty) })) }) : null;
  const submit = async event => {
    event.preventDefault();
    setState({ busy: true, error: '' });
    const payload = {
      ...Object.fromEntries(['kind', 'pedimento', 'import_date', 'supplier', 'invoice', 'currency', 'fx_rate', 'notes'].map(key => [key, form[key]])),
      ...Object.fromEntries([...IMPORT_COSTS.map(([key]) => key), 'iva_mxn'].map(key => [key, form[key] === '' ? 0 : form[key]])),
      ...(form.kind === 'entrada' && !initial ? { received_date: form.received_date, location: form.location } : {}),
      lines: form.lines.map(line => ({ sku: line.sku, qty: Number(line.qty), unit_cost: line.unit_cost, content: items.get(line.sku)?.tracks_content ? line.content : 'no_aplica' })),
    };
    try {
      if (initial) await repository.updateImportCosts(initial.id, payload); else await repository.registerImport({ ...payload, request_id: requestId });
      await onSaved();
    } catch (error) { setState({ busy: false, error: error.message }); }
  };

  return <form className="inventory-form" onSubmit={submit}>
    <h2>{initial ? `Editar costos del pedimento ${initial.pedimento}` : 'Registrar importación'}</h2>
    {!initial && <fieldset className="inventory-choice"><legend>¿La mercancía ya está contada en el inventario inicial?</legend>
      <label><input type="radio" name="kind" checked={form.kind === 'historica'} onChange={() => patch({ kind: 'historica' })} />Sí. Solo registra su costo, sin sumar piezas.</label>
      <label><input type="radio" name="kind" checked={form.kind === 'entrada'} onChange={() => patch({ kind: 'entrada' })} />No. Es mercancía nueva y suma piezas.</label>
    </fieldset>}
    <div className="inventory-fields">
      <label>Pedimento<input required disabled={Boolean(initial)} {...field('pedimento')} /></label>
      <label>Fecha del pedimento<input type="date" required disabled={Boolean(initial)} max={todayInMexico()} {...field('import_date')} /></label>
      {form.kind === 'entrada' && !initial && <>
        <label>Fecha de recepción<input type="date" required max={todayInMexico()} {...field('received_date')} /></label>
        <label>Bodega que recibe<select required {...field('location')}><option value="">Selecciona</option>{data.locations.filter(row => row.kind === 'bodega' && row.active).map(row => <option key={row.code} value={row.code}>{row.name}</option>)}</select></label>
      </>}
      <label>Proveedor<input {...field('supplier')} /></label>
      <label>Factura del proveedor<input {...field('invoice')} /></label>
      <label>Moneda<select {...field('currency')}>{['USD', 'EUR', 'GBP', 'MXN'].map(code => <option key={code}>{code}</option>)}</select></label>
      <label>Tipo de cambio<input type="number" required min="0.000001" step="any" {...field('fx_rate')} /></label>
    </div>
    <h3>Gastos en pesos, sin IVA</h3>
    <div className="inventory-fields">
      {IMPORT_COSTS.map(([key, label]) => <label key={key}>{label}<input type="number" min="0" step="0.01" placeholder="0.00" {...field(key)} /></label>)}
      <label>IVA pagado (no suma al costo)<input type="number" min="0" step="0.01" placeholder="0.00" {...field('iva_mxn')} /></label>
    </div>
    <h3>Productos de la factura</h3>
    <div className="inventory-lines">{form.lines.map((line, index) => <fieldset key={line.key}><legend>Producto {index + 1}</legend>
      <label className="wide">Producto<select required disabled={Boolean(initial)} value={line.sku} onChange={event => patchLine(line.key, { sku: event.target.value, content: '' })}><option value="">Selecciona</option>{data.items.map(item => <option key={item.sku} value={item.sku}>{item.sku} · {item.description}</option>)}</select></label>
      <label>Unidades<input type="number" required disabled={Boolean(initial)} min="1" step="1" value={line.qty} onChange={event => patchLine(line.key, { qty: event.target.value })} /></label>
      <label>Costo unitario ({form.currency})<input type="number" required min="0" step="any" value={line.unit_cost} onChange={event => patchLine(line.key, { unit_cost: event.target.value })} /></label>
      {form.kind === 'entrada' && !initial && items.get(line.sku)?.tracks_content && <label>Contenido<select required value={line.content} onChange={event => patchLine(line.key, { content: event.target.value })}><option value="">Selecciona</option>{CONTENT_CHOICES.filter(key => key !== 'con_acumuladores' || !items.get(line.sku).kit).map(key => <option key={key} value={key}>{CONTENT_LABELS[key]}</option>)}</select></label>}
      {form.kind === 'entrada' && !initial && items.get(line.sku)?.tracks_content && items.get(line.sku).kit && <p className="wide inventory-muted">Registra la hielera y su set en renglones separados. Después usa "Cambio de estado o contenido" para meter el set en la hielera.</p>}
      {preview && <p className="inventory-muted">Costo unitario final: {formatCents(preview.lines[index].totalCents / preview.lines[index].qty)}</p>}
      {!initial && form.lines.length > 1 && <button type="button" onClick={() => patch({ lines: form.lines.filter(row => row.key !== line.key) })}>Quitar</button>}
    </fieldset>)}
      {!initial && <button type="button" onClick={() => patch({ lines: [...form.lines, newLine()] })}>Agregar otro producto</button>}
    </div>
    <label>Notas (opcional)<textarea rows="2" {...field('notes')} /></label>
    {preview && <p><b>Costo total: {formatCents(preview.totalCents)}</b> <span className="inventory-muted">({formatCents(preview.merchandiseCents)} de mercancía y {formatCents(preview.extrasCents)} de gastos)</span></p>}
    {state.error && <p role="alert" className="inventory-error">{state.error}</p>}
    <div className="inventory-actions"><button type="button" onClick={onClose} disabled={state.busy}>Cerrar</button><button className="inventory-primary" disabled={state.busy}>{state.busy ? 'Guardando…' : 'Guardar importación'}</button></div>
  </form>;
}
