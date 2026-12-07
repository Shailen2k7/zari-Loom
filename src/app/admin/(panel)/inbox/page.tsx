import { redirect } from "next/navigation";

// The inbox moved to its own full-screen window.
export default function InboxPage() {
  redirect("/assistant");
}
