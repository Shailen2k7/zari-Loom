"use server";
// Owner actions for WhatsApp campaigns. Every one checks the login first.
import { revalidatePath } from "next/cache";
import * as chat from "@/lib/chat-store";
import { createCampaign, refreshTemplates, sendTest, setCampaign, submitTemplate } from "@/lib/campaigns";
import { BANNED, NOT_OFFERED } from "@/lib/listing";
import { requireAdmin } from "@/lib/session";
import { audit, getProduct } from "@/lib/store";
import type { Product, TemplateKind } from "@/lib/types";
import { WaError } from "@/lib/wa";

type Done = { ok: true; message: string } | { error: string };
const PAGE = "/admin/campaigns";
const fail = (e: unknown, fallback: string): { error: string } => {
  console.error(fallback, e);
  return { error: e instanceof WaError ? e.message : fallback };
};

export async function newMessage(input: { title: string; kind: TemplateKind; body: string; codes: string[] }): Promise<Done> {
  const who = await requireAdmin();
  const title = String(input.title || "").trim().slice(0, 60), body = String(input.body || "").replace(/\r/g, "").replace(/\n{3,}/g, "\n\n").trim();
  const kind = input.kind, codes = [...new Set((input.codes ?? []).map(String))];
  if (!["text", "photo", "catalogue"].includes(kind)) return { error: "Choose the type of message." };
  if (!title) return { error: "Give the message a name." };
  if (body.length < 20 || body.length > 900) return { error: "Write between 20 and 900 characters." };
  if (/\{\{|\}\}/.test(body)) return { error: "Remove the {{ }} brackets from the message." };
  if (NOT_OFFERED.test(body)) return { error: "This mentions stitching, ready-made or home trials, which the store does not offer." };
  if (kind === "photo" && codes.length !== 1) return { error: "Choose one piece." };
  if (kind === "catalogue" && (codes.length < 2 || codes.length > 10)) return { error: "Choose between 2 and 10 pieces." };
  try {
    const products: Product[] = [];
    if (kind !== "text") for (const code of codes) {
      const p = await getProduct(code);
      if (!p || p.status !== "live" || p.stock < 1) return { error: `Piece ${code} is not in the shop.` };
      products.push(p);
    }
    if (BANNED.test(body) && !(products.length && products.every((p) => p.silkMark))) {
      return { error: "Pure silk, handloom and Silk Mark can only be written about pieces marked as Silk Mark certified." };
    }
    const t = await submitTemplate({ title, kind, body, products });
    await audit(who, "campaign.message", `${title} sent to Meta for approval`);
    revalidatePath(PAGE);
    return { ok: true, message: t.status === "APPROVED" ? "Approved by Meta. You can use it now." : "Sent to Meta for approval. This can take from a few minutes to a day." };
  } catch (e) {
    return fail(e, "Could not send the message to Meta. Please try again.");
  }
}

export async function checkMessages(): Promise<Done> {
  await requireAdmin();
  try {
    await refreshTemplates();
    revalidatePath(PAGE);
    return { ok: true, message: "Checked with Meta just now." };
  } catch (e) {
    return fail(e, "Could not check with Meta just now.");
  }
}

/** Only to the assistant's test numbers, so a test can never reach a customer. */
export async function testMessage(template: string): Promise<Done> {
  const who = await requireAdmin();
  try {
    const { testNumbers } = await chat.getBotSettings();
    if (!testNumbers.length) return { error: "Add your own number under Test numbers in the Assistant first." };
    await sendTest(String(template), testNumbers[0]);
    await audit(who, "campaign.test", template);
    return { ok: true, message: `Test sent to +${testNumbers[0]}.` };
  } catch (e) {
    return fail(e, "Could not send the test.");
  }
}

export async function startCampaign(input: { name: string; template: string; group: string; when: string; dailyLimit: number }): Promise<Done> {
  const who = await requireAdmin();
  const name = String(input.name || "").trim().slice(0, 60), limit = Math.round(Number(input.dailyLimit));
  if (!name) return { error: "Give the campaign a name." };
  if (!(limit >= 1 && limit <= 10_000)) return { error: "The daily limit must be between 1 and 10,000." };
  // The date box has no time zone: it always means India time.
  const at = input.when ? new Date(`${input.when}:00+05:30`) : new Date();
  if (isNaN(at.getTime())) return { error: "Choose a valid date and time." };
  try {
    const { people } = await createCampaign({ name, template: String(input.template), group: String(input.group || ""), scheduledAt: at.toISOString(), dailyLimit: limit, by: who });
    await audit(who, "campaign.start", `${name}: ${people} people`);
    revalidatePath(PAGE);
    if (!people) return { error: "Nobody in this group has agreed to messages yet, so nothing will be sent." };
    return { ok: true, message: `${people.toLocaleString("en-IN")} people are in the queue. Messages go out between 10 am and 8 pm.` };
  } catch (e) {
    return fail(e, "Could not start the campaign. Nothing was sent.");
  }
}

export async function changeCampaign(id: string, to: "paused" | "running" | "cancelled"): Promise<Done> {
  const who = await requireAdmin();
  if (!["paused", "running", "cancelled"].includes(to)) return { error: "Unknown action." };
  try {
    await setCampaign(String(id), to, to === "running" ? "resumed" : to === "paused" ? "You paused this campaign." : "");
    await audit(who, `campaign.${to}`, String(id));
    revalidatePath(PAGE);
    return { ok: true, message: to === "running" ? "Resumed." : to === "paused" ? "Paused. Nothing more will go out." : "Cancelled." };
  } catch (e) {
    return fail(e, "Could not change the campaign.");
  }
}
