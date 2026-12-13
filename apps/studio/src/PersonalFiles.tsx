import { useEffect, useRef, useState } from "react";
import { api, apiUrl, getToken } from "./api";
type FileRow = {id: string; name: string; contentType: string; size: number; createdAt?: string};
const sizeLabel = (size: number) => size === 0 ? "0 B" : size < 1048576 ? `${Math.max(1, Math.ceil(size / 1024))} KB` : `${(size / 1048576).toFixed(1)} MB`;
const typeLabel = (type: string) => type === "application/pdf" ? "PDF" : type === "image/png" ? "PNG image" : type === "image/jpeg" ? "JPEG image" : type;
export function PersonalFiles() {
  const [files, setFiles] = useState<FileRow[]>([]);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [preview, setPreview] = useState<{file: FileRow; url: string}>();
  const [layout, setLayout] = useState<"list" | "grid">("list");
  const [search, setSearch] = useState("");
  const [fileType, setFileType] = useState("all");
  const [sort, setSort] = useState("newest");
  const uploadInput = useRef<HTMLInputElement>(null);
  async function refresh() { const result = await api<{files: FileRow[]}>("GET", "/v1/files"); setFiles(result.files); }
  useEffect(() => { void refresh().catch(() => setError("Your files could not be loaded. Retry without uploading the same file again.")).finally(() => setLoading(false)); }, []);
  async function upload(file: File) {
    if (file.size > 10485760) { setError("Choose a file smaller than 10 MB."); return; }
    if (!["image/jpeg", "image/png", "application/pdf"].includes(file.type)) { setError("Choose a JPEG, PNG, or PDF file."); return; }
    setBusy(true); setMessage(""); setError("");
    try {
      const response = await fetch(apiUrl(`/v1/files?name=${encodeURIComponent(file.name)}`), {method: "POST", headers: {authorization: `Bearer ${getToken()}`, "content-type": file.type}, body: file});
      if (!response.ok) throw new Error();
      await refresh(); setMessage(`${file.name} saved privately. Extraction is a separate step.`);
    } catch { setError("Upload failed. Choose a JPEG, PNG, or PDF under 10 MB and retry."); }
    finally { setBusy(false); }
  }
  async function open(file: FileRow) {
    setError("");
    try { const result = await api<{url: string}>("POST", `/v1/files/${encodeURIComponent(file.id)}/access`, {}); setPreview({file, url: result.url}); }
    catch { setError(`Could not open ${file.name}. Your saved file has not changed.`); }
  }
  const shown = files.filter(file => file.name.toLowerCase().includes(search.toLowerCase()) && (fileType === "all" || fileType === "pdf" && file.contentType === "application/pdf" || fileType === "image" && file.contentType.startsWith("image/"))).sort((a,b) => sort === "name" ? a.name.localeCompare(b.name) : sort === "size" ? b.size - a.size : (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));
  const dateLabel = (value?: string) => value ? new Date(value).toLocaleDateString(undefined, {year: "numeric", month: "short", day: "numeric"}) : "Date unavailable";
  return <section className="panel drive-panel"><div className="section-heading"><div><h2>All files</h2><p className="muted">{files.length} {files.length === 1 ? "file" : "files"} · {sizeLabel(files.reduce((total,file) => total + file.size, 0))} stored privately</p></div><div className="row"><button className="secondary" disabled={busy} onClick={() => { setError(""); void refresh().catch(() => setError("Could not refresh Drive.")); }}>Refresh</button><button disabled={busy} onClick={() => uploadInput.current?.click()}>{busy ? "Uploading…" : "+ Upload file"}</button></div></div>
    <input ref={uploadInput} className="sr-only" aria-label="Upload a private document" type="file" accept="image/jpeg,image/png,application/pdf" disabled={busy} onChange={event => { const file = event.target.files?.[0]; if (file) void upload(file); event.target.value = ""; }} />
    <div className="drive-toolbar"><div className="row"><label className="sr-only" htmlFor="drive-search">Search files</label><input id="drive-search" placeholder="Search your files…" value={search} onChange={event => setSearch(event.target.value)} /><label className="sr-only" htmlFor="drive-type">File type</label><select id="drive-type" value={fileType} onChange={event => setFileType(event.target.value)}><option value="all">All types</option><option value="pdf">PDF documents</option><option value="image">Images</option></select></div><div className="row"><label className="sr-only" htmlFor="drive-sort">Sort files</label><select id="drive-sort" value={sort} onChange={event => setSort(event.target.value)}><option value="newest">Newest first</option><option value="name">Name A–Z</option><option value="size">Largest first</option></select><div className="drive-layout" role="group" aria-label="File layout"><button aria-label="List view" aria-pressed={layout === "list"} className={layout === "list" ? "active" : ""} onClick={() => setLayout("list")}>☷</button><button aria-label="Grid view" aria-pressed={layout === "grid"} className={layout === "grid" ? "active" : ""} onClick={() => setLayout("grid")}>▦</button></div></div></div>
    {message && <p role="status" className="notice">{message}</p>}{error && <p role="alert" className="error">{error}</p>}
    {loading ? <p className="muted">Loading your files…</p> : !shown.length ? <div className="workspace-empty"><span aria-hidden="true">▱</span><h3>{files.length ? "No matching files" : "A home for your documents"}</h3><p className="muted">{files.length ? "Try a different name or file type." : "Upload a bill, statement, or letter. JPEG, PNG, or PDF, up to 10 MB. Files stay private until you explicitly open them."}</p>{!files.length && <button disabled={busy} onClick={() => uploadInput.current?.click()}>Upload your first file</button>}</div> : layout === "list" ? <div className="drive-table"><table><thead><tr><th>Name</th><th>Type</th><th>Added</th><th>Size</th><th><span className="sr-only">Actions</span></th></tr></thead><tbody>{shown.map(file => <tr key={file.id}><td><button className="file-name" onClick={() => void open(file)}><span className={`file-glyph ${file.contentType === "application/pdf" ? "pdf" : "image"}`} aria-hidden="true">{file.contentType === "application/pdf" ? "PDF" : "IMG"}</span><span>{file.name}</span></button></td><td>{typeLabel(file.contentType)}</td><td>{dateLabel(file.createdAt)}</td><td>{sizeLabel(file.size)}</td><td><button className="secondary" aria-label={`Open ${file.name}`} onClick={() => void open(file)}>Open ↗</button></td></tr>)}</tbody></table></div> : <div className="drive-grid">{shown.map(file => <article className="drive-file" key={file.id}><button className="file-preview" onClick={() => void open(file)} aria-label={`Open ${file.name}`}><span className={`file-glyph ${file.contentType === "application/pdf" ? "pdf" : "image"}`}>{file.contentType === "application/pdf" ? "PDF" : "IMG"}</span></button><div className="drive-file-info"><h3 title={file.name}>{file.name}</h3><p className="muted">{typeLabel(file.contentType)} · {sizeLabel(file.size)}</p><p className="muted">{dateLabel(file.createdAt)}</p><button className="secondary" onClick={() => void open(file)}>Open file ↗</button></div></article>)}</div>}
    {preview && <div className="drive-preview-backdrop"><section className="drive-preview-dialog" role="dialog" aria-modal="true" aria-label={`Preview ${preview.file.name}`}><header><div><h2>{preview.file.name}</h2><p className="muted">{typeLabel(preview.file.contentType)} · {sizeLabel(preview.file.size)} · Private preview</p></div><div className="row"><a href={preview.url} target="_blank" rel="noopener noreferrer">Open original ↗</a><button className="secondary" aria-label="Close file preview" onClick={() => setPreview(undefined)}>Close</button></div></header>{preview.file.contentType.startsWith("image/") ? <div className="drive-image-preview"><img src={preview.url} alt={preview.file.name} /></div> : <iframe title={`PDF preview: ${preview.file.name}`} src={preview.url} referrerPolicy="no-referrer" />}<p className="muted">This access link expires shortly. Close and reopen the file if the preview expires.</p></section></div>}
    <p className="drive-privacy muted">Private storage · File access requires your workspace authorization and uses an expiring link.</p>
  </section>;
}
