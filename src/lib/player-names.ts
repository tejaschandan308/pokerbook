// Player names are display labels only — settlements always use player IDs.
// Duplicate checks compare trimmed, whitespace-collapsed, case-insensitive
// names so "Aman", " aman " and "AMAN" count as the same person.

export function normalizePlayerName(name: string) {
  return name.trim().replace(/\s+/g, " ");
}

export function playerNameKey(name: string) {
  return normalizePlayerName(name).toLowerCase();
}

export type NameProblem = "blank" | "duplicate";

export const NAME_PROBLEM_MESSAGES: Record<NameProblem, string> = {
  blank: "needs a name.",
  duplicate: "already at the table.",
};

/** Problem with adding `name` to a table that already has `existingNames`. */
export function findNameProblem(
  name: string,
  existingNames: string[],
): NameProblem | null {
  const key = playerNameKey(name);
  if (!key) return "blank";
  return existingNames.some((existing) => playerNameKey(existing) === key)
    ? "duplicate"
    : null;
}

/**
 * Validates a whole roster. The first occurrence of a name is accepted and
 * later repeats are flagged, so the message points at the row to change.
 */
export function validatePlayerNames(names: string[]) {
  const seen = new Set<string>();
  const problems = names.map<NameProblem | null>((name) => {
    const key = playerNameKey(name);
    if (!key) return "blank";
    if (seen.has(key)) return "duplicate";
    seen.add(key);
    return null;
  });
  return {
    problems,
    normalized: names.map(normalizePlayerName),
    isValid: problems.every((p) => p === null),
  };
}
