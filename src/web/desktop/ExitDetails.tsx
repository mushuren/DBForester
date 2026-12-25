import { Alert } from 'antd';
import { desktopExitImpact, type DesktopExitRequest } from '../../shared/desktop-exit';
import PendingEditsList from '../shared/ui/PendingEditsList';
import './exit-details.css';

interface Props {
  request: DesktopExitRequest;
  busy: boolean;
  error?: string;
  onReview: (id: string) => void;
}

export default function ExitDetails({ request, busy, error, onReview }: Props) {
  const impact = desktopExitImpact(request.snapshot);
  return <div className="desktop-exit-body" aria-live="polite" aria-busy={busy}>
    {(error || request.error) && <Alert type="error" showIcon message={error || request.error}/>}
    {impact.items.length > 0 && <ul className="desktop-exit-impacts">{impact.items.map(item => <li key={item}>{item}</li>)}</ul>}
    {!!request.snapshot.drafts?.length && <PendingEditsList items={request.snapshot.drafts} disabled={busy} onReview={onReview}/>}
    {impact.note && <p className="desktop-exit-note">{impact.note}</p>}
  </div>;
}
