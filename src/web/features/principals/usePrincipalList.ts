import { feedbackFor, type Feedback } from '../../shared/api/feedback';
import { useCallback, useEffect, useRef, useState } from 'react';
import { principalError, readPrincipalList, type PrincipalQuery } from './principalApi';
import type { PrincipalRecord } from './principalModel';

export function usePrincipalList(connectionId: string, query: PrincipalQuery, active: boolean, denied = false) {
  const key = JSON.stringify([connectionId, query.kind, query.database, !!query.allUsers]);
  const generation = useRef(0), controller = useRef<AbortController>();
  const loadedKey = useRef(''), invalid = useRef(false);
  const latest = useRef({ key, active, mounted: true });
  latest.current.key = key; latest.current.active = active;
  useEffect(() => { latest.current.mounted = true; return () => { latest.current.mounted = false; }; }, []);
  const [state, setState] = useState<{key:string;rows:PrincipalRecord[];loading:boolean;loaded:boolean;error:string;feedback?:Feedback}>({ key, rows: [] as PrincipalRecord[], loading: false, loaded: false, error: '' });
  const load = useCallback(async () => {
    if (!latest.current.mounted) return;
    // A permission recheck can interrupt a refresh after a grant. Only a successful read
    // makes the previous rows current again when this list becomes active.
    invalid.current = true;
    if (!latest.current.active || latest.current.key !== key) return;
    const ticket = ++generation.current;
    controller.current?.abort(); controller.current = new AbortController();
    setState(old => ({ key, rows: old.key === key ? old.rows : [], loaded: old.key === key && old.loaded, loading: true, error: '' }));
    try {
      const rows = await readPrincipalList(connectionId, query, controller.current.signal);
      if (ticket !== generation.current) return;
      loadedKey.current = key; invalid.current = false;
      setState({ key, rows, loaded: true, loading: false, error: '' });
    } catch (error) {
      if (ticket === generation.current) setState(old => ({ ...old, loading: false, error: principalError(error), feedback:feedbackFor(error,query.kind==='users'?'usersInfo':'rolesInfo') }));
    }
  // The serialized key contains every query field; re-renders must not cancel reads.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, active]);
  useEffect(() => {
    if (denied) {
      loadedKey.current = '';
      setState({ key, rows: [], loaded: false, loading: false, error: '' });
    } else if (active && (loadedKey.current !== key || invalid.current)) void load();
    else setState(old => ({ ...old, loading: false }));
    return () => { generation.current++; controller.current?.abort(); };
  }, [key, active, load, denied]);
  return { feedback:undefined, ...(!denied && state.key === key ? state : { key, rows: [], loaded: false, loading: active, error: '' }), refresh: load };
}
