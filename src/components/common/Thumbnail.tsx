import { invoke } from "@tauri-apps/api/core";
import { useState, type ComponentProps } from "react";
import { toAssetUrl } from "@/lib/ipc";

// Cache cleanup leaves stable paths intact. Only rebuild visible, missing previews.
export function Thumbnail({
  path,
  onError,
  ...props
}: Omit<ComponentProps<"img">, "src"> & { path?: string | null }) {
  const [retry, setRetry] = useState("");
  if (!path) return null;
  const url = toAssetUrl(path);
  return (
    <img
      {...props}
      src={path === retry ? `${url}?rebuilt=1` : url}
      onError={(e) => {
        if (retry === path) return onError?.(e);
        const image = e.currentTarget;
        void invoke("rebuild_thumbnail", { path })
          .then(() => {
            if (image.isConnected && image.getAttribute("src") === url) setRetry(path);
          })
          .catch(() => onError?.(e));
      }}
    />
  );
}
