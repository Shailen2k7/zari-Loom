import type { Metadata } from "next";
import { delivery, site } from "@/config/site";
import { inr } from "@/lib/format";
import { Policy, Section } from "@/components/Policy";

export const metadata: Metadata = {
  title: "Shipping and returns",
  description: `How ${site.brand} ships across India, what delivery costs, and why every order is packed on video, and our no-returns policy.`,
  alternates: { canonical: "/policies/shipping-returns" },
};

export default function ShippingReturnsPage() {
  return (
    <Policy title="Shipping and returns" intro="Every piece is checked by hand and photographed in full before it ships, so what you see is what arrives.">
      <Section title="Where we deliver">
        <p>We deliver across India. Orders ship the next working day and usually arrive in 3 to 6 days, depending on your pincode.</p>
        <p>You will get your tracking details on WhatsApp once your parcel is on its way.</p>
      </Section>
      <Section title="Delivery charges">
        <p>Shipping is free on orders above {inr(delivery.freeShippingAbove)}. Below that, delivery costs {inr(delivery.shippingFee)}, shown before you pay.</p>
        <p>All prices include taxes. There is no cash on delivery: orders are paid by UPI or card.</p>
      </Section>
      <Section title="Packed on video">
        <p>Every order is filmed while it is packed, from the piece itself to the sealed parcel, so there is a clear record of exactly what was sent and its condition.</p>
      </Section>
      <Section title="No returns or exchanges">
        <p>Because every piece is checked by hand, photographed in full and packed on video, all sales are final. We do not accept returns or exchanges, and we do not give refunds for a change of mind.</p>
        <p>Please look at every photo and ask us anything on WhatsApp before you order. We are happy to send more photos first.</p>
      </Section>
      <Section title="If something looks wrong">
        <p>If your parcel arrives opened or something looks wrong, message us on WhatsApp on the day of delivery with photos or an unboxing video and your order number. Our team will look into it with you.</p>
      </Section>
      <Section title="Payments that cannot go through">
        <p>If a piece sells out while you are paying, we refund you in full straight away.</p>
      </Section>
      <Section title="Colours">
        <p>We photograph every piece in daylight. Screens vary a little, so a shade can look slightly different on your phone. If you are unsure, ask us for a video on WhatsApp before you order.</p>
      </Section>
    </Policy>
  );
}
