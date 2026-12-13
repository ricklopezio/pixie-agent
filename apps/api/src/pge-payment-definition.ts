import { canonicalJson, newDefinition, type AutomationDefinition } from "@gateway/definition";

export const OLD_PAYMENT_LABEL = "Pay bill";
export const PAYMENT_LABEL = "Submit simulated payment";
export const BILL_AMOUNT_CENTS = 19_218;

/** Server-side whitelist of SYNTHETIC saved funding methods. Labels are masked demo descriptions, never real account numbers. */
export const FUNDING_OPTIONS = [
  {id: "demo-checking-0000", label: "Demo checking 0000", kind: "bank", feeCents: 0},
  {id: "demo-business-card-1001", label: "Demo Business card 1001", kind: "card", feeCents: 150},
  {id: "demo-personal-card-2002", label: "Demo Personal card 2002", kind: "card", feeCents: 150},
] as const;
export type FundingOption = (typeof FUNDING_OPTIONS)[number];
export type FundingId = FundingOption["id"];
export type FundingLabel = FundingOption["label"];
export const DEFAULT_FUNDING: FundingOption = FUNDING_OPTIONS[0];
export const FUNDING_IDS = FUNDING_OPTIONS.map(option => option.id) as [FundingId, ...FundingId[]];
export const FUNDING_LABELS = FUNDING_OPTIONS.map(option => option.label) as [FundingLabel, ...FundingLabel[]];
export const fundingById = (id: string): FundingOption | undefined => FUNDING_OPTIONS.find(option => option.id === id);
export const fundingByLabel = (label: string): FundingOption | undefined => FUNDING_OPTIONS.find(option => option.label === label);
const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;
function requireFunding(label: string) {
  const option = fundingByLabel(label);
  if (!option) throw new Error("Unsupported synthetic funding method");
  return option;
}
export const paymentTotalCents = (label: string) => BILL_AMOUNT_CENTS + requireFunding(label).feeCents;

/** The checking text is unchanged from the original single-method simulator so existing receipts still verify. */
export function receiptText(id: string, funding: string = DEFAULT_FUNDING.label) {
  const option = requireFunding(funding);
  const amount = option.feeCents ? `${dollars(BILL_AMOUNT_CENTS)} + ${dollars(option.feeCents)} fee = ${dollars(BILL_AMOUNT_CENTS + option.feeCents)}` : dollars(BILL_AMOUNT_CENTS);
  return `SIMULATED PG&E payment ${id} posted: ${amount} from ${option.label}`;
}
export function paymentDefinition(base: string, id: string, token: string, version: 1 | 2, funding: string = DEFAULT_FUNDING.label): AutomationDefinition {
  const option = requireFunding(funding);
  const origin = new URL(base).origin;
  const label = version === 1 ? OLD_PAYMENT_LABEL : PAYMENT_LABEL;
  return { ...newDefinition({id: `pge-sandbox-payment-v${version}`, name: `Simulated PG&E payment · skill v${version}`, startUrl: `${origin}/demo/pge-payments/${id}/${token}`, allowedOrigins: [origin]}),
    repository: "personal", method: "pay-pge-sandbox", effect: "write", keyFields: ["receipts.fields.id"],
    checkpoints: [{id: "submit-payment", objective: `Click '${label}' once, only in this approved simulator, and verify the exact receipt.`,
      // The funding and total checks make a definition built for one method stop before any click on a page approved for another.
      precondition: [{kind: "labelPresent", label}, {kind: "textPresent", text: `Approved amount ${dollars(BILL_AMOUNT_CENTS)}`}, {kind: "textPresent", text: `Funding: ${option.label}`}, {kind: "textPresent", text: `Approved total ${dollars(BILL_AMOUNT_CENTS + option.feeCents)}`}, {kind: "itemAbsent", list: "receipts", text: "{{receipt}}"}],
      postcondition: [{kind: "itemPresent", list: "receipts", text: "{{receipt}}"}], allowedEffects: ["click"], maxActions: 2,
      mutation: {kind: "create", list: "receipts", value: "{{receipt}}", requirePrefix: "SIMULATED PG&E payment "}}],
    inputs: [{name: "receipt", type: "string", required: true, source: {kind: "caller"}, binding: {checkpointId: "submit-payment", targetLabel: label}}],
    lists: {receipts: {item: ".receipt", text: ".receipt-text", fields: {id: {attribute: "data-receipt-id"}}}},
    outputs: [{name: "receipts", type: "list", required: true, extractor: {kind: "listItems", checkpointId: "submit-payment", list: "receipts"}}, {name: "observedAt", type: "date", required: true, extractor: {kind: "observedAt"}}],
    assertions: [{kind: "listContainsInput", output: "receipts", input: "receipt"}, {kind: "listUniqueField", output: "receipts", field: "id"}],
    limits: {maxActions: 2, deadlineMs: 60_000}};
}

/** Writes remain disabled except for the exact reviewed, same-origin simulator contract for a whitelisted funding method. */
export function isSandboxPaymentDefinition(definition: AutomationDefinition) {
  try {
    const url = new URL(definition.startUrl);
    const match = url.pathname.match(/^\/demo\/pge-payments\/([a-f0-9-]{36})\/([A-Za-z0-9_-]{43})$/);
    const version = definition.id === "pge-sandbox-payment-v1" ? 1 : definition.id === "pge-sandbox-payment-v2" ? 2 : null;
    if (!match || !version || url.search || url.hash || (url.protocol !== "https:" && !["127.0.0.1", "localhost"].includes(url.hostname))) return false;
    const actual = canonicalJson(definition);
    return FUNDING_LABELS.some(funding => actual === canonicalJson(paymentDefinition(url.origin, match[1]!, match[2]!, version, funding)));
  } catch { return false; }
}
