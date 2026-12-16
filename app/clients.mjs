import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

const digest = (secret) => createHash('sha256').update(secret).digest();
const missingPassword = digest(randomBytes(32));
const newSecret = (bytes) => randomBytes(bytes).toString('base64url');
const cookieName = 'irinochi_client';
const sessionSeconds = 7 * 24 * 60 * 60;

export function clientCookie(token, secure) {
  return `${cookieName}=${token}; Path=/client/; Max-Age=${token ? sessionSeconds : 0}; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`;
}

export function clientToken(cookie = '') {
  const cookies = cookie.split(';').map((part) => part.trim());
  const value = cookies.find((part) => part.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
  return /^[\w-]{43}$/.test(value || '') ? value : '';
}

export function clientAccounts(db, transaction) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS clients (
      id TEXT PRIMARY KEY, login TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
      password_hash BLOB NOT NULL, enabled INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS client_projects (
      client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      PRIMARY KEY (client_id, project_id)
    );
    CREATE TABLE IF NOT EXISTS client_sessions (
      token_hash BLOB PRIMARY KEY, client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS client_sessions_client ON client_sessions(client_id);
  `);
  const getClient = db.prepare('SELECT id, login, name, enabled FROM clients WHERE id = ?');
  const getLogin = db.prepare('SELECT id, password_hash, enabled FROM clients WHERE login = ?');
  const listClients = db.prepare('SELECT id, login, name, enabled FROM clients ORDER BY name, login');
  const clientProjects = db.prepare('SELECT project_id FROM client_projects WHERE client_id = ? ORDER BY project_id');
  const addClient = db.prepare('INSERT INTO clients (id, login, name, password_hash) VALUES (?, ?, ?, ?)');
  const editClient = db.prepare('UPDATE clients SET name = ?, enabled = ? WHERE id = ?');
  const assign = db.prepare('INSERT INTO client_projects (client_id, project_id) VALUES (?, ?)');
  const unassignAll = db.prepare('DELETE FROM client_projects WHERE client_id = ?');
  const setPassword = db.prepare('UPDATE clients SET password_hash = ? WHERE id = ?');
  const addSession = db.prepare('INSERT INTO client_sessions VALUES (?, ?, ?)');
  const deleteSession = db.prepare('DELETE FROM client_sessions WHERE token_hash = ?');
  const revokeSessions = db.prepare('DELETE FROM client_sessions WHERE client_id = ?');
  const expireSessions = db.prepare('DELETE FROM client_sessions WHERE expires_at <= ?');
  const getSession = db.prepare(`SELECT c.id, c.login, c.name FROM client_sessions s
    JOIN clients c ON c.id = s.client_id WHERE s.token_hash = ? AND s.expires_at > ? AND c.enabled = 1`);
  const listProjects = db.prepare(`SELECT p.* FROM projects p JOIN client_projects cp ON cp.project_id = p.id
    WHERE cp.client_id = ? ORDER BY p.created_at, p.id`);
  const allowedProject = db.prepare('SELECT 1 FROM client_projects WHERE client_id = ? AND project_id = ?');

  function view(row) {
    return { ...row, enabled: Boolean(row.enabled), projectIds: clientProjects.all(row.id).map((project) => project.project_id) };
  }

  return {
    list: () => listClients.all().map(view),
    get: (id) => getClient.get(id),
    projects: (id) => listProjects.all(id),
    canUseProject: (id, projectId) => Boolean(allowedProject.get(id, projectId)),
    create(login, name, projectIds) {
      return transaction(() => {
        if (getLogin.get(login)) return null;
        const id = randomUUID();
        const password = newSecret(18);
        addClient.run(id, login, name, digest(password));
        for (const projectId of projectIds) assign.run(id, projectId);
        return { client: view(getClient.get(id)), password };
      });
    },
    update(id, name, projectIds, enabled) {
      return transaction(() => {
        editClient.run(name, Number(enabled), id);
        unassignAll.run(id);
        for (const projectId of projectIds) assign.run(id, projectId);
        if (!enabled) revokeSessions.run(id);
        return view(getClient.get(id));
      });
    },
    reset(id) {
      const password = newSecret(18);
      transaction(() => {
        setPassword.run(digest(password), id);
        revokeSessions.run(id);
      });
      return { client: view(getClient.get(id)), password };
    },
    login(login, password) {
      return transaction(() => {
        const row = getLogin.get(login);
        if (!timingSafeEqual(digest(password), row?.password_hash ?? missingPassword) || !row?.enabled) return '';
        const now = Date.now();
        const token = newSecret(32);
        expireSessions.run(now);
        addSession.run(digest(token), row.id, now + sessionSeconds * 1000);
        return token;
      });
    },
    session(token) {
      return token ? getSession.get(digest(token), Date.now()) : undefined;
    },
    logout(token) {
      if (token) deleteSession.run(digest(token));
    },
  };
}
