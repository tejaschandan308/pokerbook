export function PlayerAvatar({ name, photo }: { name: string; photo?: string | null }) {
  if (photo && /^data:image\/jpeg;base64,[a-zA-Z0-9+/]+=*$/.test(photo)) {
    return (
      <span
        aria-hidden="true"
        className="seatIcon portrait"
        style={{ backgroundImage: `url("${photo}")`, backgroundSize: "cover" }}
      />
    );
  }
  const words = name.trim().split(/\s+/);
  const initials = [words[0], ...(words.length > 1 ? words.slice(-1) : [])]
    .map((word) => Array.from(word)[0])
    .join("")
    .toUpperCase();
  const tone = Array.from(name).reduce((sum, c) => sum + c.charCodeAt(0), 0) % 4;
  return (
    <span aria-hidden="true" className={`seatIcon tone${tone}`}>
      {initials}
    </span>
  );
}
