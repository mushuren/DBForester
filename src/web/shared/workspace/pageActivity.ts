/** A lifetime belongs to one page in one authenticated workspace. */
export class PageActivity {
  active: boolean;
  alive = true;
  revision = 0;
  private listeners = new Set<() => void>();
  private leaving = new Set<() => void>();
  constructor(active = true) { this.active = active; }
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  snapshot = () => this.active;
  onLeave = (callback: () => void) => { this.leaving.add(callback); return () => { this.leaving.delete(callback); }; };
  setActive(active: boolean) {
    if (active === this.active) return;
    this.active = active; this.revision++;
    if (!active) for (const callback of [...this.leaving]) callback();
    for (const listener of [...this.listeners]) listener();
  }
  dispose() { this.setActive(false); this.alive = false; this.revision++; }
}
// Inspect incomplete JSON too: a partially typed credential must not survive navigation.
export function hasCredentialDraft(value: string): boolean {
  for (const key of value.matchAll(/"((?:\\.|[^"\\])*)"\s*:/g)) {
    try {if (/^(pwd|password|uri|connectionString|secret|token)$/i.test(JSON.parse('"'+key[1]+'"'))) return true;}
    catch { /* Keep inspecting the other keys of an incomplete draft. */ }
  }
  return false;
}
export function workspaceIdentity(user: {id:string;is_admin:boolean}, connection: {
  id:string;updated_at?:number;runtime_revision?:number;role:string;read_only:boolean;
}, database:string, collection:string) {
  return JSON.stringify([user.id,user.is_admin,connection.id,connection.runtime_revision??connection.updated_at??0,
    connection.role,connection.read_only,database,collection]);
}

// Read results must be separated by grant. Drafts and open contexts stay with
// the same login and runtime even when the member's connection role changes.
export function editIdentity(...[user,connection,database,collection]: Parameters<typeof workspaceIdentity>) {
  return workspaceIdentity(user,{...connection,role:''},database,collection);
}
