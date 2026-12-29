import { useCallback, useEffect, useState } from 'react';
import { createInventoryClient, createInventoryRepository } from './inventoryRepository.js';
import { ROLE_LABELS } from './inventoryLabels.js';
import StockPanel from './StockPanel.jsx';
import MovementsPanel from './MovementsPanel.jsx';
import ImportsPanel from './ImportsPanel.jsx';
import ReportPanel from './ReportPanel.jsx';
import CatalogPanel from './CatalogPanel.jsx';
import './inventory.css';

const client = createInventoryClient(import.meta.env.VITE_SUPABASE_URL, import.meta.env.VITE_SUPABASE_ANON_KEY);
const repository = client && createInventoryRepository(client);
const TABS = [['stock', 'Existencias'], ['movements', 'Movimientos'], ['imports', 'Importaciones'], ['report', 'Reporte contable'], ['catalog', 'Productos']];

export default function InventoryView({ companies }) {
  const [user, setUser] = useState(undefined);
  const [member, setMember] = useState(undefined);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState('stock');

  useEffect(() => {
    if (!client) return undefined;
    client.auth.getSession().then(({ data: { session } }) => setUser(session?.user ?? null), () => setUser(null));
    const { data: { subscription } } = client.auth.onAuthStateChange((_event, session) => setUser(session?.user ?? null));
    return () => subscription.unsubscribe();
  }, []);

  const reload = useCallback(async () => {
    try { setData(await repository.load()); setError(''); } catch (failure) { setError(failure.message); }
  }, []);

  const userId = user?.id;
  useEffect(() => {
    let current = true;
    setMember(undefined); setData(null); setError('');
    if (!userId) return undefined;
    repository.member(userId).then(found => {
      if (!current) return;
      setMember(found);
      if (found) reload();
    }, failure => { if (current) setError(failure.message); });
    return () => { current = false; };
  }, [userId, reload]);

  if (!client) return <section className="inventory"><div className="inventory-empty"><h1>Inventario</h1><p>Esta versión no está conectada a la base de datos, así que el inventario no se puede consultar aquí.</p></div></section>;
  if (user === undefined) return <section className="inventory"><p className="inventory-muted">Cargando…</p></section>;
  if (user === null) return <SignIn />;

  const canWrite = member?.role === 'admin' || member?.role === 'operador';
  const props = { data, member, canWrite, repository, reload, companies };
  return (
    <section className="inventory">
      <header className="inventory-heading">
        <div>
          <h1>Inventario</h1>
          <p className="inventory-muted">{member ? `${member.name} · ${ROLE_LABELS[member.role]}` : user.email}</p>
        </div>
        <div className="inventory-actions">
          {member && <button type="button" onClick={reload}>Actualizar</button>}
          <button type="button" onClick={() => client.auth.signOut({ scope: 'local' })}>Cerrar sesión</button>
        </div>
      </header>
      {error && <p role="alert" className="inventory-error">{error} <button type="button" onClick={reload}>Reintentar</button></p>}
      {member === null && <div className="inventory-empty"><h2>Tu cuenta todavía no tiene acceso al inventario</h2><p>Pide a un administrador que te dé de alta como administrador, operador o contador.</p></div>}
      {member && <>
        <nav className="inventory-tabs" aria-label="Secciones de inventario">
          {TABS.map(([key, label]) => <button key={key} type="button" aria-current={tab === key ? 'page' : undefined} onClick={() => setTab(key)}>{label}</button>)}
        </nav>
        {!data && !error && <p className="inventory-muted">Cargando inventario…</p>}
        {data && tab === 'stock' && <StockPanel {...props} />}
        {data && tab === 'movements' && <MovementsPanel {...props} />}
        {data && tab === 'imports' && <ImportsPanel {...props} />}
        {data && tab === 'report' && <ReportPanel {...props} />}
        {data && tab === 'catalog' && <CatalogPanel {...props} />}
      </>}
    </section>
  );
}

function SignIn() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [state, setState] = useState({ busy: false, error: '' });
  const submit = async event => {
    event.preventDefault();
    setState({ busy: true, error: '' });
    const { error } = await client.auth.signInWithPassword({ email: email.trim(), password });
    setState({ busy: false, error: !error ? '' : error.code === 'invalid_credentials' ? 'Correo o contraseña incorrectos.' : `No se pudo iniciar sesión: ${error.message}` });
  };
  return (
    <section className="inventory">
      <form className="inventory-signin" onSubmit={submit}>
        <h1>Inventario</h1>
        <p className="inventory-muted">Los costos y existencias solo se muestran a personas autorizadas.</p>
        <label>Correo<input type="email" autoComplete="username" required value={email} onChange={event => setEmail(event.target.value)} /></label>
        <label>Contraseña<input type="password" autoComplete="current-password" required value={password} onChange={event => setPassword(event.target.value)} /></label>
        {state.error && <p role="alert" className="inventory-error">{state.error}</p>}
        <button className="inventory-primary" disabled={state.busy}>{state.busy ? 'Entrando…' : 'Entrar'}</button>
      </form>
    </section>
  );
}
