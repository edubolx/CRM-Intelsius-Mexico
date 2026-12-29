import { useMemo, useState } from 'react';
import { downloadAccountingWorkbook, reportNotes } from './accountingWorkbook.js';
import { buildReport } from './inventoryCosting.js';
import { formatCents, formatQty, todayInMexico } from './inventoryLabels.js';

const COLUMNS = [['initial', 'Saldo inicial'], ['opening', 'Carga inicial'], ['imports', 'Importaciones'], ['sales', 'Ventas'], ['adjustments', 'Ajustes'], ['final', 'Saldo final']];

export default function ReportPanel({ data, member }) {
  const today = todayInMexico();
  const [period, setPeriod] = useState({ from: `${today.slice(0, 4)}-01-01`, to: today });
  const [state, setState] = useState({ busy: false, error: '' });
  const valid = period.from && period.to && period.from <= period.to;
  const report = useMemo(() => (valid ? buildReport(data, period.from, period.to) : null), [data, period, valid]);
  const download = async () => {
    setState({ busy: true, error: '' });
    try {
      const generatedAt = new Date().toLocaleString('es-MX', { timeZone: 'America/Mexico_City', dateStyle: 'short', timeStyle: 'short' });
      await downloadAccountingWorkbook(data, report, { generatedAt, generatedBy: member.name });
      setState({ busy: false, error: '' });
    } catch (error) { setState({ busy: false, error: `No se pudo generar el Excel: ${error.message}` }); }
  };
  const set = key => event => setPeriod(previous => ({ ...previous, [key]: event.target.value }));

  return <>
    <div className="inventory-toolbar">
      <label>Desde<input type="date" value={period.from} onChange={set('from')} /></label>
      <label>Hasta<input type="date" value={period.to} onChange={set('to')} /></label>
      <button type="button" className="inventory-primary" disabled={!report || state.busy} onClick={download}>{state.busy ? 'Generando…' : 'Descargar Excel'}</button>
    </div>
    {state.error && <p role="alert" className="inventory-error">{state.error}</p>}
    {!valid && <p role="alert" className="inventory-error">Revisa el periodo: la fecha inicial debe ser anterior a la final.</p>}
    {report && <>
      {report.pendingSkus.length > 0 && <p className="inventory-warning"><b>Reporte incompleto.</b> Faltan costos de {report.pendingSkus.length} {report.pendingSkus.length === 1 ? 'producto' : 'productos'} ({formatQty(report.totals.final.pendingQty)} unidades en existencia). Registra sus pedimentos en Importaciones.</p>}
      <div className="inventory-cards">
        <div><span>Unidades al cierre</span><strong>{formatQty(report.totals.final.qty)}</strong></div>
        <div><span>Valor del inventario con costo</span><strong>{report.totals.final.pendingQty > 0 && !report.totals.final.cents ? 'Pendiente' : formatCents(report.totals.final.cents)}</strong></div>
        <div><span>Costo de ventas</span><strong>{formatCents(-report.totals.sales.cents || 0)}</strong></div>
      </div>
      <div className="inventory-table"><table>
        <thead><tr><th>SKU</th>{COLUMNS.map(([key, label]) => <th key={key} className="num">{label}</th>)}<th className="num">Costo unitario</th></tr></thead>
        <tbody>
          {report.rows.map(row => <tr key={row.sku}><td><span className="sku">{row.sku}</span><div className="inventory-muted">{row.description}</div></td>
            {COLUMNS.map(([key]) => <td key={key} className="num">{row[key].qty || row[key].cents ? <>{formatQty(row[key].qty)}<div className={row[key].cents == null ? 'pending' : 'inventory-muted'}>{formatCents(row[key].cents)}</div></> : '–'}</td>)}
            <td className="num">{row.final.qty ? formatCents(row.unitCents) : '–'}</td></tr>)}
          {!report.rows.length && <tr><td colSpan="8" className="inventory-muted">No hay inventario en este periodo.</td></tr>}
        </tbody>
      </table></div>
      <h2>Criterios del reporte</h2>
      <p>Costo promedio ponderado, en pesos mexicanos.</p>
      <ul className="inventory-notes">{reportNotes(report).map(note => <li key={note}>{note}</li>)}</ul>
    </>}
  </>;
}
