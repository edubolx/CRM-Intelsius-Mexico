import { useMemo, useState } from 'react';
import { outstandingRentals } from './inventoryCosting.js';
import { FORM_LABELS, describePiece, groupKits } from './kits.js';
import { bucketKey, buildMovement, defaultReturnDate, isIncoming, isReturn, looseSets, needsClient, needsLooseSet, needsReason } from './movementModel.js';
import { CONDITION_LABELS, CONTENT_CHOICES, CONTENT_LABELS, FORM_TYPES, MOVEMENT_LABELS, formatDate, todayInMexico } from './inventoryLabels.js';

const emptyLine = () => ({ key: crypto.randomUUID(), sku: '', set: '', to_set: '', qty: '', location: '', condition: 'disponible', content: '', to_location: '', to_condition: '', to_content: '', available: null });
const Options = ({ labels, keys = Object.keys(labels) }) => keys.map(key => <option key={key} value={key}>{labels[key]}</option>);

export default function MovementForm({ data, member, repository, companies, onClose, onSaved }) {
  const [requestId] = useState(() => crypto.randomUUID());
  const [form, setForm] = useState({ type: 'venta', date: todayInMexico(), client_name: '', document: '', reason: '', notes: '', expected_return: '', origin_op: '', lines: [emptyLine()] });
  const [state, setState] = useState({ busy: false, error: '' });
  const items = useMemo(() => new Map(data.items.map(item => [item.sku, item])), [data.items]);
  const warehouses = data.locations.filter(row => row.kind === 'bodega' && row.active);
  const warehouseCodes = new Map(data.locations.filter(row => row.kind === 'bodega').map(row => [row.code, row.name]));
  const buckets = groupKits(data.balances, data.items).filter(row => warehouseCodes.has(row.location) && row.form !== 'dentro');
  const rentals = outstandingRentals(data).filter(({ operation }) => operation.type === form.type.replace('retorno', 'salida'));
  const { type } = form;

  const patch = values => setForm(previous => ({ ...previous, ...values }));
  const patchLine = (key, values) => setForm(previous => ({ ...previous, lines: previous.lines.map(line => (line.key === key ? { ...line, ...values } : line)) }));
  const changeType = next => patch({ type: next, origin_op: '', expected_return: defaultReturnDate(next, form.date), lines: isReturn(next) ? [] : [emptyLine()] });
  const chooseOrigin = id => {
    const rental = rentals.find(({ operation }) => operation.id === Number(id));
    patch({ origin_op: id, lines: groupKits(rental?.lines || [], data.items).map(line => ({ ...emptyLine(), ...line, available: line.qty, to_location: warehouses[0]?.code || '', to_condition: line.condition, to_content: line.content })) });
  };
  const chooseBucket = (key, value) => {
    const bucket = buckets.find(row => bucketKey(row) === value);
    patchLine(key, bucket ? { sku: bucket.sku, set: bucket.set, to_set: '', location: bucket.location, condition: bucket.condition, content: bucket.content, available: bucket.qty, to_condition: bucket.condition, to_content: bucket.content } : { ...emptyLine(), key });
  };
  const submit = async event => {
    event.preventDefault();
    try {
      const payload = buildMovement(form, { items: data.items, companies, requestId });
      setState({ busy: true, error: '' });
      await repository.registerMovement(payload);
      await onSaved();
    } catch (error) { setState({ busy: false, error: error.message }); }
  };

  return <form className="inventory-form" onSubmit={submit}>
    <h2>Registrar movimiento</h2>
    <div className="inventory-fields">
      <label>Movimiento<select value={type} onChange={event => changeType(event.target.value)}><Options labels={MOVEMENT_LABELS} keys={FORM_TYPES.filter(key => key !== 'inventario_inicial' || member.role === 'admin')} /></select></label>
      <label>Fecha<input type="date" required max={todayInMexico()} value={form.date} onChange={event => patch({ date: event.target.value, ...(type === 'prestamo_salida' ? { expected_return: defaultReturnDate(type, event.target.value) } : {}) })} /></label>
      {needsClient(type) && <label>Cliente<input required list="inventory-companies" value={form.client_name} onChange={event => patch({ client_name: event.target.value })} placeholder="Elige una empresa del CRM o escríbela" /></label>}
      <datalist id="inventory-companies">{companies.map(company => <option key={company.id} value={company.name} />)}</datalist>
      {isReturn(type) && <label className="wide">Salida que se devuelve<select required value={form.origin_op} onChange={event => chooseOrigin(event.target.value)}><option value="">{rentals.length ? 'Selecciona' : 'No hay salidas pendientes'}</option>{rentals.map(({ operation }) => <option key={operation.id} value={operation.id}>Folio {operation.id} · {operation.client_name} · {formatDate(operation.op_date)}</option>)}</select></label>}
      {(type === 'renta_salida' || type === 'prestamo_salida') && <label>Retorno esperado<input type="date" min={form.date} value={form.expected_return} onChange={event => patch({ expected_return: event.target.value })} /></label>}
      <label>{type === 'venta' ? 'Factura' : 'Documento (opcional)'}<input value={form.document} onChange={event => patch({ document: event.target.value })} /></label>
      {needsReason(type) && <label className="wide">Motivo<input required value={form.reason} onChange={event => patch({ reason: event.target.value })} /></label>}
    </div>

    <div className="inventory-lines">
      {form.lines.map((line, index) => {
        const item = items.get(line.sku);
        return <fieldset key={line.key}><legend>Producto {index + 1}</legend>
          {isIncoming(type) && <>
            <label className="wide">Producto<select required value={line.sku} onChange={event => patchLine(line.key, { sku: event.target.value, content: '', set: '' })}><option value="">Selecciona</option>{data.items.filter(row => row.active).map(row => <option key={row.sku} value={row.sku}>{row.sku} · {row.description}</option>)}</select></label>
            <label>Bodega<select required value={line.location} onChange={event => patchLine(line.key, { location: event.target.value })}><option value="">Selecciona</option>{warehouses.map(row => <option key={row.code} value={row.code}>{row.name}</option>)}</select></label>
            <label>Estado<select value={line.condition} onChange={event => patchLine(line.key, { condition: event.target.value })}><Options labels={CONDITION_LABELS} /></select></label>
            {item?.tracks_content && <label>Contenido<select required value={line.content} onChange={event => patchLine(line.key, { content: event.target.value, set: '' })}><option value="">Selecciona</option><Options labels={CONTENT_LABELS} keys={CONTENT_CHOICES} /></select></label>}
            {item?.tracks_content && item.kit && line.content === 'con_acumuladores' && <label className="wide">Set que lleva adentro<select required value={line.set} onChange={event => patchLine(line.key, { set: event.target.value })}><option value="">Selecciona</option>{data.items.filter(row => row.active && !row.tracks_content && row.kit === item.kit).map(row => <option key={row.sku} value={row.sku}>{row.sku} · {row.description}</option>)}</select></label>}
          </>}
          {isReturn(type) && <p className="wide"><b>{line.sku}{line.set && ` + ${line.set}`}</b> · {describePiece(line, items)}<br /><span className="inventory-muted">El cliente tiene {line.available} · {CONDITION_LABELS[line.condition]}{FORM_LABELS[line.form] && ` · ${FORM_LABELS[line.form]}`}</span></p>}
          {!isIncoming(type) && !isReturn(type) && <label className="wide">Existencia<select required value={line.sku ? bucketKey(line) : ''} onChange={event => chooseBucket(line.key, event.target.value)}><option value="">Selecciona</option>{buckets.map(row => <option key={bucketKey(row)} value={bucketKey(row)}>{row.sku}{row.set && ` + ${row.set}`} · {FORM_LABELS[row.form] && `${FORM_LABELS[row.form]} · `}{warehouseCodes.get(row.location)} · {CONDITION_LABELS[row.condition]} ({row.qty})</option>)}</select></label>}
          <label>{isReturn(type) ? 'Cantidad que regresa' : 'Cantidad'}<input type="number" required min={isReturn(type) ? 0 : 1} max={line.available ?? undefined} step="1" value={line.qty} onChange={event => patchLine(line.key, { qty: event.target.value })} /></label>
          {(type === 'transferencia' || isReturn(type)) && <label>Bodega de destino<select required value={line.to_location} onChange={event => patchLine(line.key, { to_location: event.target.value })}><option value="">Selecciona</option>{warehouses.filter(row => row.code !== line.location).map(row => <option key={row.code} value={row.code}>{row.name}</option>)}</select></label>}
          {(type === 'cambio_estado' || isReturn(type)) && line.sku && <>
            <label>Estado {isReturn(type) ? 'al regresar' : 'nuevo'}<select value={line.to_condition} onChange={event => patchLine(line.key, { to_condition: event.target.value })}><Options labels={CONDITION_LABELS} /></select></label>
            {item?.tracks_content && <label>Contenido {isReturn(type) ? 'al regresar' : 'nuevo'}<select value={line.to_content} onChange={event => patchLine(line.key, { to_content: event.target.value, to_set: '' })}><Options labels={CONTENT_LABELS} keys={isReturn(type) && item.kit && line.content !== 'con_acumuladores' ? CONTENT_CHOICES.filter(key => key !== 'con_acumuladores') : CONTENT_CHOICES} /></select></label>}
            {needsLooseSet(form, line, item) && <label className="wide">Set suelto que se mete en la hielera<select required value={line.to_set} onChange={event => patchLine(line.key, { to_set: event.target.value })}><option value="">Selecciona</option>{looseSets(data, line, item).map(row => <option key={row.sku} value={row.sku}>{row.sku} · {items.get(row.sku)?.description} ({row.qty})</option>)}</select></label>}
            {line.set && line.to_content !== 'con_acumuladores' && <p className="wide inventory-muted">El set {line.set} queda como set suelto.</p>}
          </>}
          {!isReturn(type) && form.lines.length > 1 && <button type="button" onClick={() => patch({ lines: form.lines.filter(row => row.key !== line.key) })}>Quitar</button>}
        </fieldset>;
      })}
      {!isReturn(type) && <button type="button" onClick={() => patch({ lines: [...form.lines, emptyLine()] })}>Agregar otro producto</button>}
    </div>
    <label>Notas (opcional)<textarea rows="2" value={form.notes} onChange={event => patch({ notes: event.target.value })} /></label>
    {state.error && <p role="alert" className="inventory-error">{state.error}</p>}
    <div className="inventory-actions"><button type="button" onClick={onClose} disabled={state.busy}>Cerrar</button><button className="inventory-primary" disabled={state.busy}>{state.busy ? 'Guardando…' : 'Guardar movimiento'}</button></div>
  </form>;
}
