import assert from "node:assert/strict";
import { test } from "node:test";
import { readdirSync, readFileSync } from "node:fs";

// PostgreSQL refuse une répétition {m,n} au-delà de 255 (RE_DUP_MAX) : la contrainte est acceptée à la création mais
// chaque INSERT échoue. Les migrations déjà appliquées et corrigées ensuite sont listées à part.
const FIXED_LATER = new Set(["20261224010000_google_reviews_agent.sql"]);

test("aucune regex SQL des migrations ne dépasse la borne de répétition PostgreSQL (255)", () => {
  const offenders = [];
  for (const file of readdirSync("supabase/migrations").filter((f) => f.endsWith(".sql") && !FIXED_LATER.has(f))) {
    const sql = readFileSync(`supabase/migrations/${file}`, "utf8").split("\n").filter((line) => !line.trim().startsWith("--")).join("\n");
    for (const match of sql.matchAll(/'[^']*\{(\d+)(?:,(\d+))?\}[^']*'/g)) {
      const max = Number(match[2] ?? match[1]);
      if (max > 255) offenders.push(`${file}: ${match[0].slice(0, 80)}`);
    }
  }
  assert.deepEqual(offenders, []);
});
