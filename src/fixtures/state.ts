export interface Customer { id: string; name: string; email: string }
interface NamespaceState { customers: Map<string, Customer>; nextId: number; authenticated: boolean; loginCount: number; authGeneration: number; codes: Set<string> }

/** Each fixture server owns one state store; no filesystem or external data is reset. */
export class FixtureState {
  private readonly namespaces = new Map<string, NamespaceState>();
  namespace(name: string): NamespaceState {
    let state = this.namespaces.get(name);
    if (!state) { state = { customers: new Map(), nextId: 1, authenticated: false, loginCount: 0, authGeneration: 0, codes: new Set() }; this.namespaces.set(name, state); }
    return state;
  }
  reset(name: string): void { this.namespaces.delete(name); }
}
