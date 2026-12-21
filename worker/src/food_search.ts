export function normalizeSearchText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u2018\u2019\u201A\u201B`']/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function stemToken(token: string): string {
  if (token.length < 4) return token;
  if (token.length >= 5 && token.endsWith("ies")) {
    return `${token.slice(0, -3)}y`;
  }
  if (token.endsWith("ie")) {
    return `${token.slice(0, -2)}y`;
  }
  if (
    token.length >= 5 &&
    (token.endsWith("ches") ||
      token.endsWith("shes") ||
      token.endsWith("xes") ||
      token.endsWith("zes") ||
      token.endsWith("sses"))
  ) {
    return token.slice(0, -2);
  }
  if (
    token.endsWith("s") &&
    !token.endsWith("ss") &&
    !token.endsWith("us") &&
    !token.endsWith("is") &&
    !token.endsWith("os")
  ) {
    return token.slice(0, -1);
  }
  return token;
}

export function levenshteinAtMost1(a: string, b: string): boolean {
  if (a === b) return true;
  const lenA = a.length;
  const lenB = b.length;
  const diff = Math.abs(lenA - lenB);
  if (diff > 1) return false;

  if (lenA === lenB) {
    let mismatches = 0;
    for (let i = 0; i < lenA; i++) {
      if (a.charCodeAt(i) !== b.charCodeAt(i)) {
        mismatches++;
        if (mismatches > 1) return false;
      }
    }
    return true;
  }

  const shorter = lenA < lenB ? a : b;
  const longer = lenA < lenB ? b : a;
  let i = 0;
  let j = 0;
  let skipped = false;
  while (i < shorter.length && j < longer.length) {
    if (shorter.charCodeAt(i) === longer.charCodeAt(j)) {
      i++;
      j++;
    } else {
      if (skipped) return false;
      skipped = true;
      j++;
    }
  }
  return true;
}

function tokenMatches(needle: string, haystack: string): boolean {
  if (haystack === needle) return true;
  if (needle.length >= 3 && haystack.includes(needle)) return true;
  if (needle.length >= 5 && haystack.length >= 5 && levenshteinAtMost1(needle, haystack)) {
    return true;
  }
  return false;
}

export function matchesFuzzyText(needleRaw: string, haystackRaw: string): boolean {
  const trimmedNeedle = needleRaw.trim();
  if (!trimmedNeedle) return true;

  // Preserve literal wildcard/punctuation-only checks (e.g. "%_") so they never act as match-all.
  const normNeedle = normalizeSearchText(trimmedNeedle);
  if (!normNeedle) {
    return haystackRaw.toLowerCase().includes(trimmedNeedle.toLowerCase());
  }

  // Literal check for underscore-containing tokens when the user specifically types an underscore (e.g. "Milk_Bar").
  const normHaystack = normalizeSearchText(haystackRaw);
  if (!normHaystack) return false;

  const compactNeedle = normNeedle.replace(/\s+/g, "");
  const compactHaystack = normHaystack.replace(/\s+/g, "");
  if (compactNeedle.length >= 3 && compactHaystack.includes(compactNeedle)) {
    return true;
  }

  const needleTokens = normNeedle.split(" ").filter(Boolean).map(stemToken);
  if (needleTokens.length === 0) return false;

  const haystackTokens = normHaystack.split(" ").filter(Boolean).map(stemToken);
  if (haystackTokens.length === 0) return false;

  const haystackPairs: string[] = [];
  for (let i = 0; i < haystackTokens.length - 1; i++) {
    haystackPairs.push(`${haystackTokens[i]}${haystackTokens[i + 1]}`);
  }

  // Preserve token multiplicity so e.g. "double double" requires two distinct "double" matches.
  const counts = new Map<string, number>();
  for (const tok of needleTokens) {
    counts.set(tok, (counts.get(tok) ?? 0) + 1);
  }

  const usedIndices = new Set<number>();
  // Match rarest/longest/highest-count tokens first for greedy accuracy.
  const required = Array.from(counts.entries()).sort((a, b) => {
    if (b[1] !== a[1]) return b[1] - a[1];
    return b[0].length - a[0].length;
  });

  for (const [tok, reqCount] of required) {
    let matched = 0;

    // Pass 1: exact token matches
    for (let i = 0; i < haystackTokens.length && matched < reqCount; i++) {
      if (usedIndices.has(i)) continue;
      if (haystackTokens[i] === tok) {
        usedIndices.add(i);
        matched++;
      }
    }

    // Pass 2: substring / 1-edit typo matches
    for (let i = 0; i < haystackTokens.length && matched < reqCount; i++) {
      if (usedIndices.has(i)) continue;
      if (tokenMatches(tok, haystackTokens[i]!)) {
        usedIndices.add(i);
        matched++;
      }
    }

    // Pass 3: adjacent joined token pair (e.g. "socal" matching "so cal")
    if (matched < reqCount && reqCount === 1) {
      const pairHit = haystackPairs.some(
        (hp) => hp === tok || (tok.length >= 5 && hp.length >= 5 && levenshteinAtMost1(tok, hp)),
      );
      if (pairHit) {
        matched = 1;
      }
    }

    if (matched < reqCount) {
      return false;
    }
  }

  return true;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildBrandRegexBody(brand: string): string | null {
  // Build a flexible separator pattern so "In-N-Out" matches "In N Out" and "Trader Joe's" matches "Trader Joes".
  const safeParts = brand
    .trim()
    .split(/[^a-zA-Z0-9\u2019']+/)
    .filter(Boolean)
    .map((part) => {
      const stripped = part.replace(/[\u2018\u2019']/g, "");
      if (!stripped) return "";
      if (part.includes("'") || part.includes("\u2019")) {
        return escapeRegExp(part).replace(/['\u2019]/g, "['\\u2019]?");
      }
      return escapeRegExp(stripped);
    })
    .filter(Boolean);
  if (safeParts.length === 0) return null;
  return safeParts.join("[\\s\\-\u2013\u2014]+");
}

function cleanupEdges(s: string): string {
  return s
    .replace(/^[\s,\-\u2013\u2014:]+/, "")
    .replace(/[\s,\-\u2013\u2014:]+$/, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

export function buildNormalizedFoodKey(
  name: string,
  brand: string | null,
): { key: string; cleanBaseName: string } {
  const original = name.trim();
  let base = original;

  // Step 1: Strip parenthetical segments (e.g. "(No Spread)", "(Extra Chicken No Aioli)")
  const withoutParens = cleanupEdges(base.replace(/\([^)]*\)/g, " "));
  if (withoutParens.length > 0) {
    base = withoutParens;
  }

  // Step 2: Strip comma customization tail (e.g. "Double-Double, Mustard Fried, Ketchup...")
  const commaIdx = base.indexOf(",");
  if (commaIdx !== -1) {
    const beforeComma = cleanupEdges(base.slice(0, commaIdx));
    if (beforeComma.replace(/\s+/g, "").length >= 3) {
      base = beforeComma;
    }
  }

  // Step 3: Strip redundant brand prefix/suffix (case/hyphen-insensitive)
  if (brand && brand.trim()) {
    const brandBody = buildBrandRegexBody(brand);
    if (brandBody) {
      // Trailing separator + brand (e.g. " - Urbane Cafe", " by Urbane Cafe", " Urbane Cafe")
      const trailingSepRe = new RegExp(`(?:\\s*[\\-\u2013\u2014]\\s*|\\s+by\\s+|\\s+)${brandBody}$`, "i");
      const strippedTrailing = cleanupEdges(base.replace(trailingSepRe, ""));
      if (strippedTrailing.length > 0) {
        base = strippedTrailing;
      }

      // Leading brand + optional separator (e.g. "Urbane Cafe Side Salad", "In-N-Out - French Fries")
      const leadingSepRe = new RegExp(`^${brandBody}(?:\\s*[\\-\u2013\u2014]\\s*|\\s+)`, "i");
      const strippedLeading = cleanupEdges(base.replace(leadingSepRe, ""));
      if (strippedLeading.length > 0) {
        base = strippedLeading;
      }
    }
  }

  // Step 4: Final edge cleanup
  base = cleanupEdges(base);
  if (!base) {
    base = original;
  }

  // Step 5: Stemmed compact key for grouping
  const keyTokens = normalizeSearchText(base).split(" ").filter(Boolean).map(stemToken);
  const key =
    keyTokens.length > 0
      ? keyTokens.join("")
      : normalizeSearchText(original).replace(/\s+/g, "");

  return {
    key: key || original.toLowerCase(),
    cleanBaseName: base,
  };
}
