import { notFound } from "next/navigation";
import { getCurrentUser } from "@/server/auth/current-user";
import { withScope } from "@/server/db/scope";
import { profilePhoto } from "@/modules/identity/profile-photo";

/**
 * The signed-in person's own profile photo. The URL carries the photo's
 * version, so this browser may keep it; a new photo gets a new URL.
 */
export async function GET() {
  const user = await getCurrentUser();
  if (!user) notFound();
  const photo = await withScope({ userId: user.id }, (tx) => profilePhoto(tx, user.id));
  if (!photo) notFound();
  return new Response(new Uint8Array(photo), {
    headers: {
      "Content-Type": "image/webp",
      "Content-Length": String(photo.byteLength),
      "Cache-Control": "private, max-age=31536000, immutable",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
