export type Category = "saree" | "suit_set" | "anarkali" | "suit_fabric" | "dupatta";
export type ProductStatus = "draft" | "live" | "sold_out";

export interface Media {
  /** Base path without size suffix, e.g. /products/p01-a, or a full URL when widths is empty */
  url: string;
  type: "photo" | "video";
  width: number;
  height: number;
  /** Available pre-built widths (webp). Empty means use url as is. */
  widths: number[];
}

export interface Weaver {
  id: string;
  name: string;
  village: string;
  story: string;
  /** true until the owner confirms the real weaver details */
  placeholder: boolean;
}

export interface Product {
  code: string;
  name: string;
  category: Category;
  weave: string;
  colour: string;
  colourHex: string;
  colourFamily: string;
  occasion: string[];
  price: number;
  stock: number;
  silkMark: boolean;
  weaverId: string | null;
  description: string;
  status: ProductStatus;
  drop: number;
  featured: boolean;
  media: Media[];
  /** true when the main photo shows the piece worn by a model */
  onModel?: boolean;
  /** Card image when the first photo is only one panel of a composite (the whole picture, uncut) */
  cover?: Media;
  /** set when the piece was added from the dashboard (not the seed catalogue) */
  createdAt?: string;
  /** Selling details the WhatsApp assistant uses to pick and pitch pieces. Safe to show shoppers. */
  details?: SellDetails;
}

/** What a good salesperson would know about a piece, beyond the listing basics. All optional. */
export interface SellDetails {
  zari?: string;        // e.g. "Gold zari", "Silver and copper zari"
  motif?: string;       // e.g. "Butidar", "Jangla", "Shikargah"
  border?: string;      // e.g. "Broad paisley border"
  pallu?: string;       // e.g. "Heavy pallu with peacock motifs"
  bestFor?: string[];   // slugs from config bestFor
  styling?: string;     // draping and jewellery tips
  suits?: string;       // who it flatters
  fabric?: string;      // the owner's own honest wording, e.g. "Art silk", "Silk blend". Never filled by AI.
  blouse?: string;      // e.g. "Unstitched blouse piece included", "No blouse piece"
}

/**
 * Private selling rules for one piece. Never sent to shoppers or the storefront:
 * stored in the admin-only product_sales table.
 */
export interface SalesRules {
  /** Lowest price the assistant may agree to, in rupees. null = not set. */
  floorPrice: number | null;
  /** Largest discount the assistant may give, in percent. null = use the store default. */
  maxDiscountPct: number | null;
  /** The owner's own words for pitching this piece. */
  salesNotes: string;
}

export interface BagLine {
  code: string;
  qty: number;
}

export type OrderStatus = "pending_payment" | "new" | "packed" | "shipped" | "delivered" | "cancelled";
export type PaymentMethod = "upi" | "card" | "cod";
export type PaymentStatus = "pending" | "paid" | "cod_due" | "failed";

export interface OrderItem {
  code: string;
  name: string;
  qty: number;
  unitPrice: number;
  lineTotal: number;
  image: string;
}

export interface Address {
  line1: string;
  society: string;
  tower: string;
  city: string;
  pincode: string;
}

export interface Order {
  id: string;
  createdAt: string;
  status: OrderStatus;
  customerName: string;
  phone: string;
  email: string;
  address: Address;
  slot: string;
  items: OrderItem[];
  subtotal: number;
  discount: number;
  offerCode: string;
  shipping: number;
  total: number;
  paymentMethod: PaymentMethod;
  paymentStatus: PaymentStatus;
  paymentRef: string;
  gatewayOrderId: string;
  stockTaken: boolean;
}

export interface Trial {
  id: string;
  createdAt: string;
  name: string;
  phone: string;
  society: string;
  tower: string;
  pincode: string;
  slot: string;
  pieces: string;
  status: "booked" | "done" | "cancelled";
}

export interface Contact {
  phone: string;
  name: string;
  society: string;
  optInAt: string | null;
  optInSource: string;
  consentText: string;
  unsubscribedAt: string | null;
  /** Lists this person was imported in, e.g. "Past customers". */
  groups?: string[];
}

// ---------- WhatsApp campaigns ----------
/** text: words only · photo: one piece · catalogue: 2 to 10 pieces the customer swipes through */
export type TemplateKind = "text" | "photo" | "catalogue";
export interface WaTemplate {
  name: string;
  title: string;
  kind: TemplateKind;
  body: string;
  pieces: { code: string; name: string; price: number }[];
  /** Meta's word: PENDING, APPROVED, REJECTED, PAUSED, DISABLED… */
  status: string;
  reason: string;
  createdAt: string;
}
export type CampaignStatus = "running" | "paused" | "done" | "cancelled";
export interface Campaign {
  id: string;
  name: string;
  template: string;
  /** Empty means everyone who agreed. */
  group: string;
  scheduledAt: string;
  status: CampaignStatus;
  dailyLimit: number;
  /** Why it paused, in plain words. */
  note: string;
  createdAt: string;
}
export interface CampaignStats {
  total: number; queued: number; sent: number; delivered: number; read: number; replied: number; failed: number; skipped: number; stopped: number;
}
export interface Recipient {
  id: string; campaignId: string; phone: string;
  status: "queued" | "sending" | "sent" | "delivered" | "read" | "failed" | "skipped";
  waMessageId: string; error: string; sentAt: string | null; repliedAt: string | null; optedOutAt: string | null;
}

export interface AuditEntry {
  at: string;
  actor: string;
  action: string;
  detail: string;
}

// ---------- WhatsApp conversations ----------
/** ai: the assistant replies · human: the owner has taken over · closed: archived */
export type ChatStatus = "ai" | "human" | "closed";
export type ChatSender = "customer" | "ai" | "owner" | "system";
/** text: plain message · image: a photo · card: a product card with buttons · note: an internal line only the owner sees */
export type ChatKind = "text" | "image" | "card" | "note";

/** What the assistant remembers about a chat between turns. Never shown to the customer. */
export interface ChatState {
  /** Best price the assistant has been allowed to offer, per product code. */
  offers?: Record<string, { price: number; step: number; at: string }>;
  /** Pieces already shown as cards, newest last. */
  shown?: string[];
  /** Order created from this chat, if any. */
  orderId?: string;
  /** What the assistant has already flagged to the owner, so it tells them once per matter. */
  flagNotes?: { reason: string; note: string }[];
  /** The customer wrote STOP: no marketing, and the assistant stays quiet unless they ask something real. */
  optedOut?: boolean;
  /** The last campaign message this customer answered, so the assistant knows what "this one" means. */
  campaign?: { text: string; codes: string[]; at: string };
  /** The newest customer message the assistant has answered. Anything newer still needs a reply. */
  answeredIn?: string;
}

export interface Conversation {
  id: string;
  /** WhatsApp id: digits with country code, e.g. 919876543210. "sim:…" for the dashboard test chat. */
  phone: string;
  name: string;
  status: ChatStatus;
  /** Why the owner is needed ("payment", "complaint", …). Empty when nothing is waiting. */
  needsOwner: string;
  unread: number;
  language: string;
  lastPreview: string;
  lastMessageAt: string;
  /** Last message from the customer: WhatsApp lets us reply freely for 24 hours after it. */
  lastInboundAt: string | null;
  state: ChatState;
  createdAt: string;
}

export interface ChatMessage {
  id: string;
  conversationId: string;
  direction: "in" | "out";
  sender: ChatSender;
  kind: ChatKind;
  body: string;
  /** Extras: product code and image for cards, media id for customer photos, button labels, English translation. */
  meta: Record<string, unknown>;
  waMessageId: string;
  /** sent · delivered · read · failed (outgoing only) */
  status: string;
  createdAt: string;
}

/** off: store messages only · test: reply only to the test numbers · on: reply to everyone */
export type BotMode = "off" | "test" | "on";
