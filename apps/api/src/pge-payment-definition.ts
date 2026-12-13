import { canonicalJson, newDefinition, type AutomationDefinition } from "@gateway/definition";

export const OLD_PAYMENT_LABEL = "Pay bill";
export const PAYMENT_LABEL = "Submit simulated payment";
export const receiptText = (id: string) => `SIMULATED PG&E payment ${id} posted: $192.18 from Demo checking 0000`;
export function paymentDefinition(base: string, id: string, token: string, version: 1 | 2): AutomationDefinition {
  const origin = new URL(base).origin;
  const label = version === 1 ? OLD_PAYMENT_LABEL : PAYMENT_LABEL;
  return { ...newDefinition({id: `pge-sandbox-payment-v${version}`, name: `Simulated PG&E payment · skill v${version}`, startUrl: `${origin}/demo/pge-payments/${id}/${token}`, allowedOrigins: [origin]}),
    repository: "personal", method: "pay-pge-sandbox", effect: "write", keyFields: ["receipts.fields.id"],
    checkpoints: [{id: "submit-payment", objective: `Click '${label}' once, only in this approved simulator, and verify the exact receipt.`,
      precondition: [{kind: "labelPresent", label}, {kind: "textPresent", text: "Approved amount $192.18"}, {kind: "itemAbsent", list: "receipts", text: "{{receipt}}"}],
      postcondition: [{kind: "itemPresent", list: "receipts", text: "{{receipt}}"}], allowedEffects: ["click"], maxActions: 2,
      mutation: {kind: "create", list: "receipts", value: "{{receipt}}", requirePrefix: "SIMULATED PG&E payment "}}],
    inputs: [{name: "receipt", type: "string", required: true, source: {kind: "caller"}, binding: {checkpointId: "submit-payment", targetLabel: label}}],
    lists: {receipts: {item: ".receipt", text: ".receipt-text", fields: {id: {attribute: "data-receipt-id"}}}},
    outputs: [{name: "receipts", type: "list", required: true, extractor: {kind: "listItems", checkpointId: "submit-payment", list: "receipts"}}, {name: "observedAt", type: "date", required: true, extractor: {kind: "observedAt"}}],
    assertions: [{kind: "listContainsInput", output: "receipts", input: "receipt"}, {kind: "listUniqueField", output: "receipts", field: "id"}],
    limits: {maxActions: 2, deadlineMs: 60_000}};
}

/** Writes remain disabled except for the exact reviewed, same-origin simulator contract. */
export function isSandboxPaymentDefinition(definition: AutomationDefinition) {
  try {
    const url = new URL(definition.startUrl);
    const match = url.pathname.match(/^\/demo\/pge-payments\/([a-f0-9-]{36})\/([A-Za-z0-9_-]{43})$/);
    const version = definition.id === "pge-sandbox-payment-v1" ? 1 : definition.id === "pge-sandbox-payment-v2" ? 2 : null;
    if (!match || !version || url.search || url.hash || (url.protocol !== "https:" && !["127.0.0.1", "localhost"].includes(url.hostname))) return false;
    return canonicalJson(definition) === canonicalJson(paymentDefinition(url.origin, match[1]!, match[2]!, version));
  } catch { return false; }
}
