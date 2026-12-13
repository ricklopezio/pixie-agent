import type { FastifyInstance } from "fastify";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { requireRole } from "./auth.js";
import type { PgeDemo } from "./pge-demo.js";
import { PersonalWorkspace } from "./personal-workspace.js";
import { listPersonalTasks } from "./personal-tasks.js";
import { FUNDING_IDS, FUNDING_LABELS } from "./pge-payment-definition.js";

export function registerPaymentRoutes(app: FastifyInstance, db: DatabaseSync, service?: PgeDemo) {
  app.get("/v1/personal/board/tasks", {preHandler: requireRole(db, "any")}, async req => ({tasks: service?.boardTasks(req.principal) ?? []}));
  app.get<{Params: {id: string}}>("/v1/personal/board/tasks/:id", {preHandler: requireRole(db, "any")}, async (req, reply) => {try {if (!service) throw new Error(); return await service.boardThread(req.principal, req.params.id);} catch {return reply.code(404).send({error: "Task not found or Board unavailable"});}});
  app.post<{Params: {id: string}}>("/v1/personal/board/tasks/:id/execute", {preHandler: requireRole(db, "any")}, async (req, reply) => {
    if (!z.object({confirmed: z.literal(true)}).strict().safeParse(req.body).success) return reply.code(400).send({error: "Confirm the approved work item"});
    try { if (!service) throw new Error(); return reply.code(202).send(service.startBoardTask(req.principal, req.params.id)); } catch { return reply.code(409).send({error: "Task is unavailable, not approved, or already complete"}); }
  });
  app.post("/v1/personal/board/sync", {preHandler: requireRole(db, "developer")}, async (_req, reply) => { try { await service?.syncBoard(); return {ok: true}; } catch { return reply.code(503).send({error: "Board synchronization is pending"}); } });
  const auth = {preHandler: requireRole(db, "any")};
  app.get("/v1/personal/pge/payments", auth, async req => ({payments: service?.payments.list(req.principal) ?? []}));
  app.get("/v1/personal/pge/funding-options", auth, async (_req, reply) => service ? {fundingOptions: service.payments.fundingOptions()} : reply.code(503).send({error: "Simulator unavailable"}));
  app.post("/v1/personal/pge/payments", auth, async (req, reply) => {
    const parsed = z.object({reviewRunId: z.string().uuid(), limitCents: z.number().int().positive().max(20000), fundingId: z.enum(FUNDING_IDS).optional(),taskId:z.string().uuid().optional()}).strict().safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({error: "Select a verified unpaid review, a limit no higher than $200.00, and optionally a listed synthetic funding method"});
    if (!service) return reply.code(503).send({error: "Simulator unavailable"});
    try {
      if(parsed.data.taskId && !listPersonalTasks(db,req.principal).some(t=>t.id===parsed.data.taskId&&t.merchant==="PG&E"))throw new Error("Choose a PG&E task");
      const payment=service.payments.prepare(req.principal, parsed.data.reviewRunId, parsed.data.limitCents, {fundingId: parsed.data.fundingId});
      if(parsed.data.taskId)new PersonalWorkspace(db,service).link(req.principal,parsed.data.taskId,{accountId:payment.account_id,reviewRunId:parsed.data.reviewRunId,paymentId:payment.id});
      return payment;
    }
    catch (error) { return reply.code(409).send({error: error instanceof Error ? error.message : "Proposal refused"}); }
  });
  app.get<{Params: {id: string}}>("/v1/personal/pge/payments/:id", auth, async (req, reply) => {
    try { if (!service) throw new Error(); return service.payments.get(req.principal, req.params.id); }
    catch { return reply.code(404).send({error: "Payment not found"}); }
  });
  app.post<{Params: {id: string}}>("/v1/personal/pge/payments/:id/funding", auth, async (req, reply) => {
    const parsed = z.object({fundingId: z.enum(FUNDING_IDS)}).strict().safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({error: "Choose one of the listed synthetic funding methods"});
    try { if (!service) throw new Error(); return service.payments.selectFunding(req.principal, req.params.id, parsed.data.fundingId); }
    catch { return reply.code(409).send({error: "Funding can change only before approval, execution, or posting"}); }
  });
  app.post<{Params: {id: string}}>("/v1/personal/pge/payments/:id/approve", {preHandler: requireRole(db, "developer")}, async (req, reply) => {
    const parsed = z.object({amountCents: z.number().int(), limitCents: z.number().int(), funding: z.enum(FUNDING_LABELS), confirmed: z.literal(true),
      fundingId: z.enum(FUNDING_IDS).optional(), feeCents: z.number().int().nonnegative().optional(), totalCents: z.number().int().positive().optional(), paymentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()}).strict().safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({error: "Approval must name the exact amount, limit, demo funding method, and (for fee-bearing methods) total"});
    try { if (!service) throw new Error(); return service.payments.approve(req.principal, req.params.id, parsed.data); }
    catch (error) { return reply.code(409).send({error: error instanceof Error ? error.message : "Approval refused"}); }
  });
  app.post<{Params: {id: string}}>("/v1/personal/pge/payments/:id/cancel", {preHandler: requireRole(db, "developer")}, async (req, reply) => {
    try { if (!service) throw new Error(); return service.payments.cancel(req.principal, req.params.id); }
    catch { return reply.code(409).send({error: "Approval cannot be revoked or payment is already posted"}); }
  });
  app.post<{Params: {id: string}}>("/v1/personal/pge/payments/:id/execute", auth, async (req, reply) => {
    if (!z.object({confirmed: z.literal(true)}).strict().safeParse(req.body).success) return reply.code(400).send({error: "Confirm simulated execution"});
    try { if (!service) throw new Error(); return reply.code(202).send(service.startPayment(req.principal, req.params.id)); }
    catch { return reply.code(409).send({error: "Execution refused. Check exact approval, expiration, spending limits, duplicate status, and active runs."}); }
  });
  app.post<{Params: {id: string}}>("/v1/personal/pge/payments/:id/test-regression", {preHandler:requireRole(db,"developer")}, async(req,reply)=>{
    if(!z.object({confirmed:z.literal(true)}).strict().safeParse(req.body).success) return reply.code(400).send({error:"Confirm the controlled old-label regression test"});
    try{if(!service)throw new Error();return reply.code(202).send(service.startPayment(req.principal,req.params.id,1));}catch{return reply.code(409).send({error:"Test still requires an exact valid approval and an unpaid synthetic bill"});}
  });
  app.post("/v1/personal/pge/improve", auth, async (req, reply) => {
    const parsed = z.object({failedRunId: z.string().uuid(), confirmed: z.literal(true)}).strict().safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({error: "Confirm improvement of a failed payment run"});
    try { if (!service) throw new Error(); return reply.code(202).send(await service.improvePayment(req.principal, parsed.data.failedRunId)); }
    catch { return reply.code(409).send({error: "Repair refused. Requires an unpaid label-change failure, observed replacement, unexpired approval, and configured model."}); }
  });
  const portalHeaders = {"cache-control": "private, no-store", "referrer-policy": "no-referrer", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'"};
  app.get<{Params: {id: string; token: string}}>("/demo/pge-payments/:id/:token", {logLevel: "silent"}, async (req, reply) => {
    try { if (!service) throw new Error(); return reply.headers(portalHeaders).type("text/html; charset=utf-8").send(service.payments.portal(req.params.id, req.params.token)); }
    catch { return reply.code(404).headers(portalHeaders).send({error: "Simulator link expired"}); }
  });
  app.post<{Params: {id: string; token: string}}>("/demo/pge-payments/:id/:token/submit", {logLevel: "silent"}, async (req, reply) => {
    if (String(req.body ?? "").trim() !== "") return reply.code(400).send({error: "Payment details are fixed by approval"});
    try {
      if (!service) throw new Error(); service.payments.submit(req.params.id, req.params.token);
      return reply.headers(portalHeaders).redirect(`/demo/pge-payments/${req.params.id}/${req.params.token}`, 303);
    } catch { return reply.code(409).headers(portalHeaders).send({error: "Submission refused by simulator authorization or spending policy"}); }
  });
}
