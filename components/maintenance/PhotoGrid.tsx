import type { PhotoView } from "@/modules/maintenance/photos";

/** Thumbnails that open the full photo. Every image goes through the authorized file route. */
export function PhotoGrid({ photos, orgSlug }: { photos: PhotoView[]; orgSlug: string }) {
  return (
    <div className="dw-photo-grid">
      {photos.map((photo, index) => {
        const path = `/o/${orgSlug}/files/${photo.id}`;
        return (
          <div key={photo.id} className="dw-photo">
            <a href={path} target="_blank" rel="noopener">
              {/* eslint-disable-next-line @next/next/no-img-element -- private, authorized image route */}
              <img src={`${path}?size=thumb`} alt={`Photo ${index + 1}`} loading="lazy" width={photo.width ?? undefined} height={photo.height ?? undefined} />
            </a>
          </div>
        );
      })}
    </div>
  );
}
