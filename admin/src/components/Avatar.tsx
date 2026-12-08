import { useState } from 'react';
import { initials } from '../utils';

/**
 * The supplied Yehonam SVG is the default administrator avatar. BASE_URL keeps
 * the asset address correct in both the standalone dev server and the
 * /admin/dist production build. A future personal avatar URL can be supplied
 * through `src`; if it cannot load, the existing initials fallback is used.
 */
const DEFAULT_AVATAR_SRC = `${import.meta.env.BASE_URL}icon.svg`;

type AdminAvatarProps = {
  name: string;
  src?: string | null;
  className?: string;
  label?: string;
};

export function AdminAvatar({ name, src, className = '', label }: AdminAvatarProps) {
  const [failed, setFailed] = useState(false);
  const personalSrc = typeof src === 'string' ? src.trim() : '';
  const imageSrc = failed ? '' : personalSrc || DEFAULT_AVATAR_SRC;

  return (
    <span
      className={`avatar${className ? ` ${className}` : ''}`}
      role={label ? 'img' : undefined}
      aria-label={label}
    >
      {imageSrc ? (
        <img
          className="avatar-image"
          src={imageSrc}
          alt=""
          aria-hidden={label ? undefined : true}
          onError={() => setFailed(true)}
        />
      ) : (
        <span aria-hidden="true">{initials(name)}</span>
      )}
    </span>
  );
}
