import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api } from "../api";
import { useAuditStatus } from "../components/AuditStatus";
import ErrorBox from "../components/ErrorBox";
import FindingDetailView from "../components/FindingDetailView";
import type { FeedbackChoice, FindingDetail } from "../types";

/** A single finding on its own page (direct links). The Findings inbox shows the same view in its right pane. */
export default function FindingDetailPage() {
  const { id } = useParams();
  const { refresh } = useAuditStatus();
  const [finding, setFinding] = useState<FindingDetail | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .finding(Number(id))
      .then(setFinding)
      .catch((e: Error) => setError(e.message));
  }, [id]);

  async function sendFeedback(choice: FeedbackChoice) {
    if (!finding) return;
    setBusy(true);
    try {
      const updated = await api.feedback(finding.id, choice);
      setFinding({ ...finding, status: updated.status, winner: updated.winner });
      refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <Link to={`/findings?f=${id}`} className="inline-flex items-center gap-1 rounded-md text-sm text-primary hover:underline">
        ← All findings
      </Link>
      {error && <ErrorBox message={error} />}
      {!finding && !error && <p className="text-sm text-muted">Loading…</p>}
      {finding && <FindingDetailView finding={finding} onSend={sendFeedback} busy={busy} />}
    </div>
  );
}
