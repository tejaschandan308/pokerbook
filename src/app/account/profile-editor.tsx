"use client";

import { useState } from "react";
import { PlayerAvatar } from "@/components/ui/avatar";
import { supabase } from "@/lib/supabase";

export type Profile = { handle: string; display_name: string | null; avatar: string | null };

export function Identity({ handle, profile }: { handle: string; profile?: Profile }) {
  const display = profile?.display_name;
  return (
    <span className="identity">
      <PlayerAvatar name={display || handle} photo={profile?.avatar} />
      <span>
        {display && <strong>{display}</strong>}
        <span className={display ? "secondaryHandle" : ""}>@{handle}</span>
      </span>
    </span>
  );
}

async function thumbnail(file: File) {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 8 * 1024 * 1024) {
    throw new Error("Choose a JPEG, PNG or WebP image up to 8 MB.");
  }
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 224;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Unable to prepare the photo in this browser.");
    const side = Math.min(bitmap.width, bitmap.height);
    ctx.fillStyle = "#f5f5ef";
    ctx.fillRect(0, 0, 224, 224);
    ctx.drawImage(
      bitmap,
      (bitmap.width - side) / 2,
      (bitmap.height - side) / 2,
      side,
      side,
      0,
      0,
      224,
      224,
    );
    return canvas.toDataURL("image/jpeg", 0.84);
  } finally {
    bitmap.close();
  }
}

export function ProfileEditor({
  profile,
  onClose,
  onSaved,
}: {
  profile: Profile;
  onClose: () => void;
  onSaved: (profile: Profile) => void;
}) {
  const [photo, setPhoto] = useState(profile.avatar);
  const [name, setName] = useState(profile.display_name ?? "");
  const [error, setError] = useState("");
  const [working, setWorking] = useState("");
  return (
    <form
      className="profileEdit"
      onSubmit={async (e) => {
        e.preventDefault();
        if (working) return;
        setWorking("Saving…");
        setError("");
        try {
          const { data, error } = await supabase!
            .from("pb_profiles")
            .update({ avatar: photo ?? null, display_name: name.trim() || null })
            .eq("handle", profile.handle)
            .select("handle,display_name,avatar")
            .abortSignal(AbortSignal.timeout(15000))
            .single();
          if (error || !data) throw new Error();
          onSaved(data);
        } catch {
          setError("Couldn’t save your profile. Check your connection and try again.");
        } finally {
          setWorking("");
        }
      }}
    >
      <fieldset disabled={!!working}>
        <div className="photoControls">
          <PlayerAvatar name={name.trim() || profile.handle} photo={photo} />
          <label className="photoInput">
            Choose photo
            <input
              aria-label="Choose photo"
              type="file"
              accept="image/png,image/jpeg,image/webp"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                e.target.value = "";
                setError("");
                setWorking("Preparing photo…");
                try {
                  setPhoto(await thumbnail(file));
                } catch (err) {
                  setError(
                    err instanceof Error && !(err instanceof DOMException)
                      ? err.message
                      : "Couldn’t open this image. Try a different photo.",
                  );
                } finally {
                  setWorking("");
                }
              }}
            />
          </label>
          {photo && (
            <button type="button" onClick={() => setPhoto(null)}>
              Remove photo
            </button>
          )}
        </div>
        <label>
          Display name
          <input
            maxLength={48}
            placeholder={profile.handle}
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoComplete="nickname"
          />
        </label>
        <p>
          Your photo and display name are visible to mutual friends. Use @{profile.handle} to join games.
        </p>
        {error && <p role="alert">{error}</p>}
        <div className="photoControls">
          <button className="solid">{working || "Save profile"}</button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </fieldset>
    </form>
  );
}
