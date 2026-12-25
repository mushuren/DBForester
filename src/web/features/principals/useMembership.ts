import { useEffect, useMemo, useState } from 'react';
import type { Connection } from '../../shared/types';
import { useGroupCatalog } from './GroupContext';
import { principalError, readMemberRoles } from './principalApi';
import { indexAccounts, memberCandidates, memberFilter, membershipChoices, type AccountIndex, type MembershipEdit } from './principalGroups';

export function useMembership(connection: Connection, edit: MembershipEdit | undefined,
  loading: boolean, allUsersRestriction?: string) {
  const { groups, db, unavailable } = useGroupCatalog();
  const [snapshot, setSnapshot] = useState<{ accounts: AccountIndex; membersOf?: string }>();
  const [failure, setFailure] = useState('');
  const fixed = edit?.fixedTargets ? edit.targets : undefined;
  const restriction = fixed ? undefined : allUsersRestriction;
  const filter = edit && memberFilter(edit);
  const removing = filter?.joined ? filter.key : undefined;
  // When removing members, the catalog already identifies the accounts to look up.
  // If the preselected role is cleared, the account picker needs the full list again.
  const source = removing && !fixed && !edit?.targets.length ? groups.get(removing) : undefined;
  const members = source?.member_count != null ? source.members : undefined;
  const accounts = snapshot?.membersOf && snapshot.membersOf !== removing ? undefined : snapshot?.accounts;
  const needsRead = !!edit && !restriction && !accounts && !failure;
  const reset = (initial?: AccountIndex) => {
    setSnapshot(initial && { accounts: initial });
    setFailure('');
  };

  useEffect(() => {
    if (!needsRead) return;
    const controller = new AbortController();
    void readMemberRoles(connection.id, fixed ?? members, controller.signal).then(rows => {
      if (!controller.signal.aborted) setSnapshot({ accounts: indexAccounts(rows), membersOf: members ? removing : undefined });
    }).catch(error => {
      if (!controller.signal.aborted) setFailure(principalError(error));
    });
    return () => controller.abort();
  }, [connection.id, fixed, members, removing, needsRead]);

  const candidates = useMemo(() => edit && !fixed && accounts && !restriction
    ? memberCandidates(accounts, edit) : undefined, [accounts, edit, fixed, restriction]);
  const choices = useMemo(() => edit && accounts && !restriction && !unavailable && !loading
    ? membershipChoices(accounts, edit, db, groups) : undefined,
  [accounts, edit, db, groups, restriction, unavailable, loading]);

  const missing = accounts && edit && !restriction && !unavailable && !loading && !choices;
  const error = failure || (missing ? '所选账号已变化，请刷新后重新选择。' : '');
  const status = loading ? '正在加载分组…' : needsRead ? '正在核对分组归属…'
    : unavailable || error || restriction ? '无法核对分组归属，请刷新后重试' : undefined;
  const adjusted = edit && choices &&
    (choices.add.value.length !== edit.add.length || choices.remove.value.length !== edit.remove.length);
  const canPreview = !!edit?.targets.length && !!choices && !adjusted &&
    !!(choices.add.value.length || choices.remove.value.length);
  return { reset, candidates, choices, status, error, adjusted, canPreview, needsRead };
}
