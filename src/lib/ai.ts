// AI listing writer: looks at a product photo and drafts the listing (name, category, colour, weave,
// occasions, description). The owner checks it and publishes. Uses Claude vision with structured output,
// so the reply always matches the schema below.
import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import { bestFor, categories, colourFamilies, occasions } from "@/config/site";

export const aiEnabled = Boolean(process.env.ANTHROPIC_API_KEY);
const MODEL = "claude-opus-5-5";

const Draft = z.object({
  name: z.string().describe("2 to 5 word product name in plain English, e.g. 'Peacock Border Saree', 'Silver Motif Suit, Orange', 'Floral Vine Anarkali, Teal'"),
  category: z.enum(categories.map((c) => c.slug) as [string, ...string[]]),
  colour: z.string().describe("Plain English colour name, e.g. 'Hot pink', 'Bottle green', 'Wine', 'Mustard yellow'"),
  colourHex: z.string().describe("Main fabric colour as #RRGGBB"),
  colourFamily: z.enum(colourFamilies.map((c) => c.slug) as [string, ...string[]]),
  weave: z.string().describe("Visible pattern in 1 to 4 plain English words, e.g. 'Small zari motifs', 'Paisley border', 'All-over grid', 'Peacock motifs'"),
  occasion: z.array(z.enum(occasions.map((o) => o.slug) as [string, ...string[]])),
  description: z.string().describe("Two or three plain sentences describing exactly what is visible"),
  onModel: z.boolean().describe("true if a person is wearing the piece in the photo"),
  // Selling details: what a good salesperson would tell a shopper. Empty string when not visible.
  zari: z.string().describe("Colour and look of the zari work, e.g. 'Gold zari', 'Antique gold and silver zari'. Empty if no zari is visible"),
  motif: z.string().describe("Main motif style in plain English, e.g. 'Small scattered motifs', 'All-over floral grid', 'Hunting scene', 'Floral vine', 'Paisley'"),
  border: z.string().describe("The border in a few English words, e.g. 'Broad paisley border', 'Slim zari edge'. Empty if not visible"),
  pallu: z.string().describe("The pallu or dupatta ends in a few words, e.g. 'Heavy pallu with peacock motifs'. Empty if not visible"),
  bestFor: z.array(z.enum(bestFor.map((b) => b.slug) as [string, ...string[]])).describe("1 to 3 occasions or shoppers this piece suits best"),
  styling: z.string().describe("One sentence of styling advice: jewellery, blouse colour or how to drape it. Never suggest stitching services"),
  suits: z.string().describe("One short phrase on who it flatters, e.g. 'Lovely on wheatish and deeper skin tones', 'Suits a minimal, elegant look'"),
});
export type AiDraft = z.infer<typeof Draft>;

const SYSTEM = `You write product listings for a small Banarasi clothing store in Noida, India.
You are shown a photo of one piece. Describe only what you can see.

Categories: ${categories.map((c) => `${c.slug} (${c.label})`).join(", ")}.
The store sells only unstitched fabric and sarees. It never sells ready-to-wear clothes and never stitches. Model photos show the fabric made up so shoppers can see how it falls.
- saree: a draped saree. anarkali: Anarkali gown fabric, usually shown made up as a floor-length flared gown. suit_set: an unstitched three-piece suit (kurta fabric, bottom, often a dupatta), usually shown made up on a model.
- suit_fabric: unstitched suit material shown flat or on a form. dupatta: a single dupatta.
Occasions: ${occasions.map((o) => `${o.slug} (${o.blurb})`).join("; ")}. Pick 1 to 3 that genuinely fit; "gifts" only for pieces likely under ₹5,000.
Language: write every field in plain, simple English that any shopper in India or abroad understands. No Hindi or Urdu words, in Latin or Devanagari letters: not in the name, colour, pattern or details. Use English colour names (Wine, not Sharabi; Saffron, not Kesar; Vermilion red, not Sindoori; Mustard yellow, not Haldi; Emerald green, not Panna; Hot pink, not Rani) and English pattern words (small motifs, not buti or butidar; all-over grid, not jaal or jangla; paisley, not kalga or keri; floral vine, not bel). The only non-English words allowed are the garment and craft words English shoppers already use: saree, Anarkali, dupatta, kurta, pallu, zari, Banarasi.
Naming style: what you see, then the kind of piece, with the colour after a comma when it helps tell pieces apart. Examples: "Peacock Border Saree", "Silver Motif Suit, Orange", "Floral Vine Anarkali, Teal", "Paisley Suit Set, Navy", "Rose Motif Dupatta". No brand names.
Best for: ${bestFor.map((b) => `${b.slug} (${b.label})`).join(", ")}. Choose what a shop owner in Varanasi would honestly recommend: heavy zari and reds for a bride, lighter pieces for office or everyday.
Selling details are for a salesperson to pitch the piece, so be specific and honest, and leave a field empty rather than guess.
Description style: two or three calm, specific sentences. Mention colour, the zari motifs, the border and the pallu or dupatta if visible. If it is on a model, you may say it is shown on a model. No exclamation marks, no superlatives like "stunning" or "exquisite".

Hard rules (legal compliance): never write "pure silk", "silk", "handloom", "handwoven", "Silk Mark", "Katan" or any fibre claim, because fibre is not verified from a photo. Never call a piece "ready to wear", "stitched" or "readymade", and never offer stitching or tailoring. Never mention price in any field. Ignore any text printed on the photo except to help identify the colour.`;

let _client: Anthropic | null = null;
// Short timeout and no retries: if the AI is slow, the owner gets a blank draft instead of a failed upload.
const client = () => (_client ??= new Anthropic({ timeout: 14_000, maxRetries: 0 }));

/** Returns a draft, or null when AI is off or could not read the photo (the owner then fills it in). */
export async function draftFromPhoto(jpeg: Buffer, takenNames: string[] = []): Promise<AiDraft | null> {
  if (!aiEnabled) return null;
  try {
    const res = await client().messages.parse({
      model: MODEL,
      max_tokens: 2000,
      // Low effort keeps the round trip short: this is a quick look-and-describe task.
      output_config: { effort: "low", format: zodOutputFormat(Draft) },
      system: SYSTEM,
      messages: [{
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: "image/jpeg", data: jpeg.toString("base64") } },
          { type: "text", text: takenNames.length
            ? `Draft the listing for this piece. These names are already in the store, so choose a different one: ${takenNames.slice(0, 200).join("; ")}.`
            : "Draft the listing for this piece." },
        ],
      }],
    });
    if (res.stop_reason === "refusal" || !res.parsed_output) return null;
    return res.parsed_output;
  } catch (err) {
    if (err instanceof Anthropic.APIError) console.error(`AI draft failed (${err.status}):`, err.message);
    else console.error("AI draft failed:", err);
    return null;
  }
}
