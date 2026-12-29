import { useState } from 'react';

const BLANK = { sku: '', description: '', family: '', unit: 'pieza', kit: '', tracks_content: false, active: true, aliases: [] };

export default function CatalogPanel({ data, canWrite, repository, reload }) {
  const [editing, setEditing] = useState(null);
  const [state, setState] = useState({ busy: false, error: '' });
  const isNew = editing && !data.items.some(item => item.sku === editing.sku && editing.saved);
  const open = item => { setState({ busy: false, error: '' }); setEditing({ ...item, aliasText: item.aliases.join(', '), kit: item.kit || '' }); };
  const patch = values => setEditing(previous => ({ ...previous, ...values }));
  const submit = async event => {
    event.preventDefault();
    setState({ busy: true, error: '' });
    try {
      await repository.saveItem({ ...editing, aliases: editing.aliasText.split(',').map(value => value.trim()).filter(Boolean) }, isNew);
      await reload(); setEditing(null);
    } catch (error) { setState({ busy: false, error: error.message.includes('duplicate key') ? 'Ese SKU ya existe.' : error.message }); }
  };
  return <>
    {canWrite && !editing && <div className="inventory-toolbar"><button type="button" className="inventory-primary" onClick={() => open(BLANK)}>Agregar producto</button></div>}
    {editing && <form className="inventory-form" onSubmit={submit}>
      <h2>{isNew ? 'Agregar producto' : `Editar ${editing.sku}`}</h2>
      <div className="inventory-fields">
        <label>SKU<input required disabled={!isNew} value={editing.sku} onChange={event => patch({ sku: event.target.value })} /></label>
        <label className="wide">Descripción<input required value={editing.description} onChange={event => patch({ description: event.target.value })} /></label>
        <label>Familia<input value={editing.family} onChange={event => patch({ family: event.target.value })} /></label>
        <label>Unidad<input required value={editing.unit} onChange={event => patch({ unit: event.target.value })} /></label>
        <label>Medida que comparten hielera y set (opcional)<input list="inventory-kits" value={editing.kit} onChange={event => patch({ kit: event.target.value })} placeholder="Ejemplo: Orca M 23 L" /></label>
        <datalist id="inventory-kits">{[...new Set(data.items.map(item => item.kit).filter(Boolean))].map(kit => <option key={kit} value={kit} />)}</datalist>
        <label className="wide">Códigos en bodegas, separados por comas<input value={editing.aliasText} onChange={event => patch({ aliasText: event.target.value })} /></label>
        <label className="check"><input type="checkbox" checked={editing.tracks_content} onChange={event => patch({ tracks_content: event.target.checked })} />Puede llevar acumuladores adentro</label>
        <label className="check"><input type="checkbox" checked={editing.active} onChange={event => patch({ active: event.target.checked })} />Activo</label>
      </div>
      {state.error && <p role="alert" className="inventory-error">{state.error}</p>}
      <div className="inventory-actions"><button type="button" onClick={() => setEditing(null)} disabled={state.busy}>Cerrar</button><button className="inventory-primary" disabled={state.busy}>{state.busy ? 'Guardando…' : 'Guardar producto'}</button></div>
    </form>}
    <div className="inventory-table"><table>
      <thead><tr><th>SKU</th><th>Descripción</th><th>Familia</th><th>Unidad</th><th>Códigos en bodegas</th><th></th></tr></thead>
      <tbody>{data.items.map(item => <tr key={item.sku} className={item.active ? '' : 'cancelled'}>
        <td className="sku">{item.sku}</td><td>{item.description}</td><td>{item.family}</td><td>{item.unit}</td><td>{item.aliases.join(', ')}</td>
        <td>{canWrite && <button type="button" onClick={() => open({ ...item, saved: true })}>Editar</button>}</td>
      </tr>)}
      {!data.items.length && <tr><td colSpan="6" className="inventory-muted">Aún no hay productos.</td></tr>}</tbody>
    </table></div>
  </>;
}
