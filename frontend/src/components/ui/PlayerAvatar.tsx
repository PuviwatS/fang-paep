"use client";

import { useState } from "react";
import styles from "./PlayerAvatar.module.css";

const avatars = ["🐱", "🐻", "🦊", "🐼", "🐸", "🐨", "🐯", "🐧"];

export function PlayerAvatar({
  name,
  id = name,
  avatarUrl,
  className = "",
}: {
  name: string;
  id?: string;
  avatarUrl?: string | null;
  className?: string;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  const index = [...id].reduce((sum, character) => sum + character.charCodeAt(0), 0) % avatars.length;
  const picture = avatarUrl && failed !== avatarUrl ? avatarUrl : null;
  return (
    <span
      className={`${styles.avatar} ${className}`}
      data-avatar={index}
      role="img"
      aria-label={`รูปโปรไฟล์ ${name}`}
    >
      {picture ? (
        // The server supplies a bounded, normalized JPEG and profile previews use local data URLs.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={picture} alt="" onError={() => setFailed(picture)} />
      ) : (
        avatars[index]
      )}
    </span>
  );
}
