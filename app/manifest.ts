import type { MetadataRoute } from "next";

/** Installable web app: name, colours and the Dwello icon. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Dwello",
    short_name: "Dwello",
    start_url: "/",
    display: "standalone",
    background_color: "#09243d",
    theme_color: "#09243d",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
