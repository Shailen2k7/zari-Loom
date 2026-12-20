// The buttons on campaign messages. Every one keeps the customer in the chat, where the assistant can finish the sale.
// People stop messages by replying STOP, which is written on every message, so no button is spent on it.
import type { TemplateKind } from "./types";

/** [what the customer sees, what the tap means]. Meta allows 25 letters; more than three buttons hides some behind a list. */
export function campaignButtons(kind: TemplateKind, code = ""): [string, string][] {
  if (kind === "catalogue") return [["Buy this", `buy:${code}`], ["More photos", `photos:${code}`]];
  if (kind === "photo") return [["Buy this", `buy:${code}`], ["More photos", `photos:${code}`], ["Similar pieces", "campaign:more"]];
  return [["For a wedding", "campaign:wedding"], ["For a festival", "campaign:festival"], ["For a gift", "campaign:gift"]];
}

/** What the assistant should do when one of them is tapped. */
export function campaignTap(buttonId: string): string {
  const three = "Use find_pieces, then in this same reply show three cards at clearly different prices (one easy, one middle, one special)";
  switch (buttonId) {
    case "campaign:wedding": return `they are shopping for a wedding. ${three}. Then ask one question: is it for the bride, for close family or to wear as a guest?`;
    case "campaign:festival": return `they are shopping for a festival. ${three}, mixing sarees and suits. Then ask one question: saree or suit?`;
    case "campaign:gift": return `they are shopping for a gift. ${three}, easy to gift and not bridal. Then ask one question: who is it for?`;
    default: return "show them pieces now, close in look and price to the ones in the offer but not the same ones, then ask which one they like";
  }
}
