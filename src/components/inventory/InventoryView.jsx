import { useCallback, useEffect, useState } from 'react';
import { supabase } from '../../supabaseClient.js';
import { useAccess } from '../access/AccessGate.jsx';
import { createInventoryRepository } from './inventoryRepository.js';
import { ROLE_LABELS } from './inventoryLabels.js';
import StockPanel from './StockPanel.jsx';
import MovementsPanel from './MovementsPanel.jsx';
import ImportsPanel from './ImportsPanel.jsx';
import ReportPanel from './ReportPanel.jsx';
import CatalogPanel from './CatalogPanel.jsx';
import './inventory.css';

const repository = supabase && createInventoryRepository(supabase);
const TABS = [['stock', 'Existencias'], ['movements', 'Movimientos'], ['imports', 'Importaciones'], ['report', 'Reporte contable'], ['catalog', 'Productos']];

export default function InventoryView({ companies }) {
  const member = useAccess();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState('stock');

  const reload = useCallback(async () => {
    try { setData(await repository.load()); setError(''); } catch (failure) { setError(failure.message); }
  }, []);

  useEffect(() => { if (member) reload(); }, [member?.email, reload]);

  if (!member) return <section className="inventory"><div className="inventory-empty"><h1>Inventario</h1><p>Esta versión no está conectada a la base de datos, así que el inventario no se puede consultar aquí.</p></div></section>;

  const canWrite = member.role !== 'contador';
  const props = { data, member, canWrite, repository, reload, companies };
  return (
    <section className="inventory">
      <header className="inventory-heading">
        <div>
          <h1>Inventario</h1>
          <p className="inventory-muted">{ROLE_LABELS[member.role]}</p>
        </div>
        <div className="inventory-actions">
          <button type="button" onClick={reload}>Actualizar</button>
        </div>
      </header>
      {error && <p role="alert" className="inventory-error">{error} <button type="button" onClick={reload}>Reintentar</button></p>}
      <nav className="inventory-tabs" aria-label="Secciones de inventario">
        {TABS.map(([key, label]) => <button key={key} type="button" aria-current={tab === key ? 'page' : undefined} onClick={() => setTab(key)}>{label}</button>)}
      </nav>
      {!data && !error && <p className="inventory-muted">Cargando inventario…</p>}
      {data && tab === 'stock' && <StockPanel {...props} />}
      {data && tab === 'movements' && <MovementsPanel {...props} />}
      {data && tab === 'imports' && <ImportsPanel {...props} />}
      {data && tab === 'report' && <ReportPanel {...props} />}
      {data && tab === 'catalog' && <CatalogPanel {...props} />}
    </section>
  );
}
