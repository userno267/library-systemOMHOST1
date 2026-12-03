// src/components/CopiesPanel.jsx
// Admin view of every physical copy of a book: accession number, status,
// who has it, plus print-label and mark lost/damaged/available actions.
import { useEffect, useState, useCallback } from "react";
import axios from "axios";

const STATUS_LABEL = {
  available: "On shelf",
  borrowed:  "Borrowed",
  damaged:   "Damaged",
  lost:      "Lost",
};

export default function CopiesPanel({ bookId }) {
  const API   = import.meta.env.VITE_API_URL;
  const token = localStorage.getItem("token");
  const headers = { Authorization: `Bearer ${token}`, "ngrok-skip-browser-warning": "true" };

  const [copies, setCopies]   = useState([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId]   = useState(null);
  const [error, setError]     = useState("");

  const load = useCallback(async () => {
    try {
      const res = await axios.get(`${API}/api/copies/book/${bookId}`, { headers });
      setCopies(res.data.copies || []);
      setError("");
    } catch (err) {
      setError(err.response?.data?.message || "Could not load copies");
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookId]);

  useEffect(() => { load(); }, [load]);

  const setStatus = async (copy, status) => {
    setBusyId(copy.id);
    try {
      await axios.patch(`${API}/api/copies/${copy.id}/status`, { status }, { headers });
      await load();
    } catch (err) {
      alert(err.response?.data?.message || "Could not update the copy");
    } finally {
      setBusyId(null);
    }
  };

  const printLabel = async (copy) => {
    setBusyId(copy.id);
    try {
      const res = await axios.post(
        `${API}/api/books/print-qrcodes`,
        { books: [{ bookId, copyIds: [copy.id] }] },
        { headers, responseType: "blob" }
      );
      const url = URL.createObjectURL(new Blob([res.data], { type: "application/pdf" }));
      window.open(url, "_blank");
    } catch {
      alert("Could not generate the label");
    } finally {
      setBusyId(null);
    }
  };

  const fmtDue = (d) =>
    d ? new Date(d).toLocaleDateString("en-PH", { month: "short", day: "numeric", timeZone: "Asia/Manila" }) : "";

  return (
    <div className="cp-wrap">
      <div className="cp-head">
        <p className="cp-title">Individual Copies</p>
        <span className="cp-count">{copies.length} total</span>
      </div>

      {loading ? (
        <p className="cp-note">Loading copies…</p>
      ) : error ? (
        <p className="cp-note cp-err">{error}</p>
      ) : copies.length === 0 ? (
        <p className="cp-note">No copies recorded for this book.</p>
      ) : (
        <div className="cp-table-wrap">
          <table className="cp-table">
            <thead>
              <tr>
                <th>Accession No.</th>
                <th>Copy</th>
                <th>Status</th>
                <th>Borrowed by</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {copies.map((c) => (
                <tr key={c.id}>
                  <td className="cp-mono">{c.accession_no}</td>
                  <td className="cp-mono">#{c.copy_no}</td>
                  <td><span className={`cp-badge cp-${c.status}`}>{STATUS_LABEL[c.status] || c.status}</span></td>
                  <td>
                    {c.borrower
                      ? <>{c.borrower}<span className="cp-due"> · due {fmtDue(c.due_date)}</span></>
                      : <span className="cp-dash">—</span>}
                  </td>
                  <td className="cp-actions">
                    <button disabled={busyId === c.id} onClick={() => printLabel(c)}>Label</button>
                    {c.status === "available" && (
                      <>
                        <button disabled={busyId === c.id} onClick={() => setStatus(c, "damaged")}>Damaged</button>
                        <button disabled={busyId === c.id} onClick={() => setStatus(c, "lost")}>Lost</button>
                      </>
                    )}
                    {(c.status === "damaged" || c.status === "lost") && (
                      <button disabled={busyId === c.id} onClick={() => setStatus(c, "available")}>Back on shelf</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <style>{`
        .cp-head { display:flex; justify-content:space-between; align-items:baseline; margin-bottom:10px; }
        .cp-title { font-family:'Fraunces',serif; font-weight:600; font-size:1rem; color:#14532D; margin:0; }
        .cp-count { font-family:'IBM Plex Mono',monospace; font-size:0.72rem; color:#5C5546; }
        .cp-note { color:#5C5546; font-size:0.86rem; margin:0; }
        .cp-err { color:#A13D2B; }
        .cp-table-wrap { overflow-x:auto; }
        .cp-table { width:100%; border-collapse:collapse; font-size:0.84rem; }
        .cp-table th { background:#EEF3E7; color:#14532D; text-align:left; padding:8px 10px; font-size:0.68rem; text-transform:uppercase; letter-spacing:0.05em; }
        .cp-table td { padding:8px 10px; border-bottom:1px solid #E4DFD3; vertical-align:middle; }
        .cp-mono { font-family:'IBM Plex Mono',monospace; font-size:0.8rem; }
        .cp-due { color:#5C5546; font-size:0.78rem; }
        .cp-dash { color:#B0A89C; }
        .cp-badge { display:inline-block; padding:2px 9px; border-radius:20px; font-size:0.7rem; font-weight:600; }
        .cp-available { background:#DCEADF; color:#14532D; }
        .cp-borrowed  { background:#F6E9C9; color:#8A6A0F; }
        .cp-damaged   { background:#FBE5D6; color:#9A4A12; }
        .cp-lost      { background:#FBDCD5; color:#A13D2B; }
        .cp-actions { white-space:nowrap; text-align:right; }
        .cp-actions button { margin-left:6px; padding:4px 10px; border:1px solid #E4DFD3; background:white; color:#14532D; border-radius:5px; font-size:0.74rem; font-weight:600; cursor:pointer; }
        .cp-actions button:hover:not(:disabled) { border-color:#14532D; background:#EEF3E7; }
        .cp-actions button:disabled { opacity:0.5; cursor:wait; }
      `}</style>
    </div>
  );
}
