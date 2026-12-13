import { useEffect, useState } from "react";
import { api, apiUrl, getToken } from "./api";
type FileRow = { id: string; name: string; contentType: string; size: number };
export function PersonalFiles() {
  const [files, setFiles] = useState<FileRow[]>([]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  async function refresh() { const result = await api<{ files: FileRow[] }>("GET", "/v1/files"); setFiles(result.files); }
  useEffect(() => { void refresh().catch(() => setMessage("Documents are unavailable.")); }, []);
  async function upload(file: File) {
    if (file.size > 10485760) { setMessage("Choose a file smaller than 10 MB."); return; }
    setBusy(true); setMessage("");
    try {
      const response = await fetch(apiUrl(`/v1/files?name=${encodeURIComponent(file.name)}`), { method: "POST", headers: { authorization: `Bearer ${getToken()}`, "content-type": file.type }, body: file });
      if (!response.ok) throw new Error();
      await refresh(); setMessage("Saved privately. Document extraction is a separate step.");
    } catch { setMessage("Upload failed. Choose a JPEG, PNG, or PDF under 10 MB."); }
    finally { setBusy(false); }
  }
  async function open(id: string) {
    try { const result = await api<{ url: string }>("POST", `/v1/files/${id}/access`, {}); window.location.assign(result.url); }
    catch { setMessage("Could not open the document."); }
  }
  return <section className="panel"><h2>Private documents</h2><p>Upload a bill photo, statement, or letter. JPEG, PNG, or PDF · up to 10 MB.</p>
    <input aria-label="Upload a private document" type="file" accept="image/jpeg,image/png,application/pdf" disabled={busy} onChange={event => { const file = event.target.files?.[0]; if (file) void upload(file); event.target.value = ""; }} />
    <p role="status">{busy ? "Uploading privately…" : message}</p>
    <ul>{files.map(file => <li key={file.id}><button onClick={() => void open(file.id)}>{file.name}</button> · {Math.ceil(file.size / 1024)} KB</li>)}</ul>
  </section>;
}
