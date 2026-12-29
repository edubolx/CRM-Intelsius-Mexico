import { createContext, useContext, useEffect, useState } from 'react';
import { supabase } from '../../supabaseClient.js';
import './access.css';

const AccessContext = createContext(null);
/** The signed-in person ({ email, name, role }), or null when the app runs without a database. */
export const useAccess = () => useContext(AccessContext);

export default function AccessGate({ children }) {
  return supabase ? <Gate>{children}</Gate> : children;
}

function Gate({ children }) {
  const [user, setUser] = useState(undefined);
  const [state, setState] = useState({ me: undefined, error: '' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => setUser(session?.user ?? null), () => setUser(null));
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => setUser(session?.user ?? null));
    return () => subscription.unsubscribe();
  }, []);

  // Keyed by id: a token refresh must not reload the app or lose what someone is typing.
  const userId = user?.id;
  useEffect(() => {
    let current = true;
    setState({ me: undefined, error: '' });
    if (!userId) return undefined;
    supabase.rpc('crm_me').then(({ data, error }) => {
      if (current) setState(error ? { me: undefined, error: error.message } : { me: data ?? null, error: '' });
    });
    return () => { current = false; };
  }, [userId, attempt]);

  if (user === null) return <SignIn />;
  if (state.error) return <Card title="No se pudo comprobar tu acceso"><p role="alert" className="access-error">{state.error}</p><button className="access-primary" type="button" onClick={() => setAttempt(value => value + 1)}>Reintentar</button><SignOut /></Card>;
  if (!user || state.me === undefined) return <p className="access-loading">Cargando…</p>;
  if (state.me === null) return <Card title="Tu cuenta todavía no tiene acceso"><p>Pide a un administrador que agregue {user.email} al CRM.</p><SignOut /></Card>;
  return <AccessContext.Provider value={{ email: user.email, ...state.me }}>{children}</AccessContext.Provider>;
}

const Card = ({ title, children }) => <main className="access"><div className="access-card"><h1>{title}</h1>{children}</div></main>;
const signOut = () => supabase.auth.signOut({ scope: 'local' });
const SignOut = () => <button type="button" onClick={signOut}>Cerrar sesión</button>;

function SignIn() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [state, setState] = useState({ busy: false, error: '' });
  const submit = async event => {
    event.preventDefault();
    setState({ busy: true, error: '' });
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
    setState({ busy: false, error: !error ? '' : error.code === 'invalid_credentials' ? 'Correo o contraseña incorrectos.' : `No se pudo iniciar sesión: ${error.message}` });
  };
  return <main className="access"><form className="access-card" onSubmit={submit}>
    <img src="/intelsius-logo.jpg" alt="Intelsius" />
    <h1>CRM Intelsius México</h1>
    <label>Correo<input type="email" autoComplete="username" required value={email} onChange={event => setEmail(event.target.value)} /></label>
    <label>Contraseña<input type="password" autoComplete="current-password" required value={password} onChange={event => setPassword(event.target.value)} /></label>
    {state.error && <p role="alert" className="access-error">{state.error}</p>}
    <button className="access-primary" disabled={state.busy}>{state.busy ? 'Entrando…' : 'Entrar'}</button>
    <p className="access-muted">Si olvidaste tu contraseña, pide a un administrador que te ponga una nueva.</p>
  </form></main>;
}

export function AccountMenu() {
  const me = useAccess();
  const [changing, setChanging] = useState(false);
  if (!me) return null;
  return <div className="access-menu">
    <span title={me.email}>{me.name}</span>
    <button type="button" onClick={() => setChanging(true)}>Cambiar contraseña</button>
    <SignOut />
    {changing && <ChangePassword email={me.email} onClose={() => setChanging(false)} />}
  </div>;
}

function ChangePassword({ email, onClose }) {
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [state, setState] = useState({ busy: false, error: '', done: false });
  const submit = async event => {
    event.preventDefault();
    if (password !== repeat) { setState({ busy: false, error: 'Las contraseñas no coinciden.', done: false }); return; }
    setState({ busy: true, error: '', done: false });
    const { error } = await supabase.auth.updateUser({ password });
    setState({ busy: false, error: !error ? '' : error.code === 'same_password' ? 'Elige una contraseña distinta a la actual.' : `No se pudo cambiar: ${error.message}`, done: !error });
  };
  return <div className="access-overlay"><form className="access-card" role="dialog" aria-modal="true" aria-labelledby="access-password" onSubmit={submit}>
    <h2 id="access-password">Cambiar contraseña</h2>
    {state.done ? <><p role="status">Tu contraseña cambió.</p><button className="access-primary" type="button" onClick={onClose}>Cerrar</button></> : <>
      <input type="email" autoComplete="username" value={email} readOnly hidden />
      <label>Contraseña nueva<input type="password" autoComplete="new-password" required minLength={8} value={password} onChange={event => setPassword(event.target.value)} /></label>
      <label>Repite la contraseña<input type="password" autoComplete="new-password" required minLength={8} value={repeat} onChange={event => setRepeat(event.target.value)} /></label>
      {state.error && <p role="alert" className="access-error">{state.error}</p>}
      <button className="access-primary" disabled={state.busy}>{state.busy ? 'Guardando…' : 'Guardar'}</button>
      <button type="button" onClick={onClose} disabled={state.busy}>Cancelar</button>
    </>}
  </form></div>;
}
