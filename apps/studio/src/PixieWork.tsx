import { useEffect, useState } from "react";
import { api } from "./api";
type Work = {paymentId: string; taskId: string; channel: string; state: string};
export function PixieWork() {
  const [tasks, setTasks] = useState<Work[]>([]);
  const [thread, setThread] = useState<{taskId: string; state: string; text: string; replies: {id: string; text: string; author: string}[]}>();
  const [error, setError] = useState("");
  async function refresh() { const result = await api<{tasks: Work[]}>("GET", "/v1/personal/board/tasks"); setTasks(result.tasks); }
  useEffect(() => { void refresh().catch(() => undefined); const timer = setInterval(() => { void refresh().catch(() => undefined); }, 5000); return () => clearInterval(timer); }, []);
  if (!tasks.length) return null;
  return <section className="panel"><div className="row"><h2>Pixie work · Vercel Board</h2><span className="badge">Intake → claim → verified result</span></div><p>Your Board tracks assigned work. Approvals and spending limits are enforced by Pixie.</p>
    <ul>{tasks.map(task => <li key={task.taskId}><strong>PG&amp;E simulation</strong> · {task.channel} · {task.state}<div className="row"><a href={`#/payments/${task.paymentId}`}>Inspect approval, receipt, and improvement</a><button onClick={() => { void api<NonNullable<typeof thread>>("GET", `/v1/personal/board/tasks/${encodeURIComponent(task.taskId)}`).then(setThread).catch(() => setError("Could not read Board thread.")); }}>Inspect Board thread</button>{task.state === "ready" && <button onClick={() => { setError(""); void api("POST", `/v1/personal/board/tasks/${encodeURIComponent(task.taskId)}/execute`, {confirmed: true}).then(refresh).catch(() => setError("Task cannot run. Check its exact approval, cap, expiration, and current status.")); }}>Claim and run approved task</button>}</div></li>)}</ul>
    {thread && <details open><summary>Board task · {thread.state}</summary><p style={{whiteSpace: "pre-wrap"}}>{thread.text}</p>{thread.replies.map(reply => <div className="panel" key={reply.id}><p className="muted">{reply.author}</p><p style={{whiteSpace: "pre-wrap"}}>{reply.text}</p></div>)}</details>}
    {error && <p className="error" role="alert">{error}</p>}
  </section>;
}
