// Import customers from an Excel or CSV file. First call reads and counts; the second (save=1) stores them.
import { consentStatement, importContacts } from "@/lib/campaigns";
import { readContactFile } from "@/lib/contact-file";
import { currentAdmin } from "@/lib/session";
import { audit } from "@/lib/store";

export const runtime = "nodejs";
export const maxDuration = 60;
const bad = (error: string, status = 400) => Response.json({ error }, { status });

export async function POST(req: Request) {
  const who = await currentAdmin();
  if (!who) return bad("Please sign in again.", 401);
  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!form || !(file instanceof File)) return bad("Choose an Excel or CSV file.");
  if (file.size > 4 * 1024 * 1024) return bad("This file is larger than 4 MB. Split it into two.");
  let data;
  try {
    data = readContactFile(Buffer.from(await file.arrayBuffer()));
  } catch {
    return bad("This file could not be read. Save it as .xlsx or .csv and try again.");
  }
  if (!data.people.length) return bad("No Indian mobile numbers were found in this file.");
  const summary = { numbers: data.people.length, names: data.people.filter((p) => p.name).length, abroad: data.abroad, duplicates: data.duplicates };
  if (form.get("save") !== "1") return Response.json(summary);

  const group = String(form.get("group") ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
  if (!group) return bad("Give this list a name.");
  const agreed = form.get("agreed") === "1", how = String(form.get("how") ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  if (agreed && how.length < 5) return bad("Write how these customers agreed, for example: on the bill form in the shop.");
  try {
    const r = await importContacts(data.people, group, agreed ? consentStatement(how) : "");
    await audit(who, "contacts.import", `${group}: ${r.added} new, ${r.updated} already there, ${agreed ? `agreed (${how})` : "no consent yet"}`);
    return Response.json({ ...summary, ...r });
  } catch (e) {
    console.error("Import failed:", e);
    return bad("Could not save the list. If this is new, run the campaigns SQL file in Supabase first.", 500);
  }
}
