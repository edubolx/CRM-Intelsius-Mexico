export const MOVEMENT_LABELS = Object.freeze({
  inventario_inicial: 'Inventario inicial',
  importacion: 'Entrada por importación',
  venta: 'Venta',
  renta_salida: 'Renta: salida',
  renta_retorno: 'Renta: retorno',
  prestamo_salida: 'Préstamo: salida',
  prestamo_retorno: 'Préstamo: retorno',
  transferencia: 'Transferencia entre bodegas',
  cambio_estado: 'Cambio de estado o contenido',
  ajuste_entrada: 'Ajuste: sobrante',
  ajuste_salida: 'Ajuste: faltante o merma',
  reverso: 'Cancelación',
});
// Imports have their own form; reversals start from the history.
export const FORM_TYPES = Object.freeze(['venta', 'renta_salida', 'renta_retorno', 'prestamo_salida', 'prestamo_retorno', 'transferencia', 'cambio_estado', 'ajuste_entrada', 'ajuste_salida', 'inventario_inicial']);
export const CONDITION_LABELS = Object.freeze({ disponible: 'Disponible', muestra: 'Muestra', danado: 'Dañado' });
export const CONTENT_LABELS = Object.freeze({ vacia: 'Sin acumuladores', con_acumuladores: 'Con acumuladores', por_confirmar: 'Por confirmar', no_aplica: 'No aplica', en_hielera: 'Dentro de hielera' });
export const CONTENT_CHOICES = Object.freeze(['vacia', 'con_acumuladores', 'por_confirmar']);
export const ROLE_LABELS = Object.freeze({ admin: 'Administrador', operador: 'Operador', contador: 'Contador (solo lectura)' });
export const IMPORT_COSTS = Object.freeze([
  ['freight_mxn', 'Flete y seguro'], ['igi_mxn', 'IGI (arancel)'], ['dta_mxn', 'DTA'],
  ['prv_mxn', 'Prevalidación (PRV)'], ['agent_mxn', 'Agente aduanal'], ['other_mxn', 'Otros gastos'],
]);

const money = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' });
export const formatCents = cents => (cents == null ? 'Pendiente' : money.format(cents / 100));
export const formatQty = value => new Intl.NumberFormat('es-MX').format(value);
export const formatDate = iso => (iso ? iso.slice(0, 10).split('-').reverse().join('/') : '');
export const todayInMexico = (now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City' }).format(now);
export const addDays = (iso, days) => {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};
